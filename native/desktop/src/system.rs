//! One bounded read per process. Neither registry keys nor WinINet settings
//! are supplied by the caller. Proxy writes and rollback stay in PowerShell.
use super::{positive, Reply};
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use windows::core::{w, PCWSTR};
use windows::Win32::{
    Foundation::{GlobalFree, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, HGLOBAL},
    Networking::WinInet::{
        InternetQueryOptionW, INTERNET_OPTION_PER_CONNECTION_OPTION, INTERNET_PER_CONN,
        INTERNET_PER_CONN_AUTOCONFIG_URL, INTERNET_PER_CONN_FLAGS_UI, INTERNET_PER_CONN_OPTIONW,
        INTERNET_PER_CONN_OPTION_LISTW, INTERNET_PER_CONN_PROXY_BYPASS,
        INTERNET_PER_CONN_PROXY_SERVER,
    },
    System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_EXPAND_SZ, REG_SZ,
        REG_VALUE_TYPE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    },
};

const UNAVAILABLE: &str = "system_unavailable";
const MAX_REQUEST: u64 = 128;
const MAX_RESPONSE: usize = 256 * 1024;

// Leave expansion to the owner so the probe never has to inherit credentials
// or the application's full process environment.
fn path_value(hive: HKEY, key: PCWSTR) -> Result<(Option<String>, bool), &'static str> {
    let mut buffer = vec![0u16; 32768];
    let mut bytes = (buffer.len() * 2) as u32;
    let mut kind = REG_VALUE_TYPE::default();
    // SAFETY: the two registry paths and value name are static UTF-16 strings.
    // bytes is the writable capacity of buffer and receives the actual size.
    let result = unsafe {
        RegGetValueW(
            hive,
            key,
            w!("Path"),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
            Some(&mut kind),
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if result == ERROR_FILE_NOT_FOUND {
        return Ok((None, false));
    }
    if result != ERROR_SUCCESS
        || !bytes.is_multiple_of(2)
        || !matches!(kind, REG_SZ | REG_EXPAND_SZ)
    {
        return Err(UNAVAILABLE);
    }
    let text = buffer.get(..bytes as usize / 2).ok_or(UNAVAILABLE)?;
    let value =
        String::from_utf16(text.strip_suffix(&[0]).unwrap_or(text)).map_err(|_| UNAVAILABLE)?;
    if value.contains('\0') {
        return Err(UNAVAILABLE);
    }
    Ok((Some(value), kind == REG_EXPAND_SZ))
}

fn paths() -> Reply {
    let (machine, machine_expand) = path_value(
        HKEY_LOCAL_MACHINE,
        w!(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    )?;
    let (user, user_expand) = path_value(HKEY_CURRENT_USER, w!("Environment"))?;
    Ok(json!({
        "machine": machine, "machineExpand": machine_expand,
        "user": user, "userExpand": user_expand,
    }))
}

struct ProxyOptions([INTERNET_PER_CONN_OPTIONW; 4]);
impl Drop for ProxyOptions {
    fn drop(&mut self) {
        // SAFETY: only the three string options own WinINet-allocated memory.
        // They start null so cleanup is also safe on partial query failure.
        for option in &self.0[1..] {
            unsafe {
                let ptr = option.Value.pszValue;
                if !ptr.is_null() {
                    let _ = GlobalFree(HGLOBAL(ptr.0.cast()));
                }
            }
        }
    }
}

fn proxy() -> Reply {
    // Match windows-proxy.ps1 exactly, including the UI's auto-detect flag.
    let mut options = ProxyOptions(
        [
            INTERNET_PER_CONN(INTERNET_PER_CONN_FLAGS_UI),
            INTERNET_PER_CONN_PROXY_SERVER,
            INTERNET_PER_CONN_PROXY_BYPASS,
            INTERNET_PER_CONN_AUTOCONFIG_URL,
        ]
        .map(|id| INTERNET_PER_CONN_OPTIONW {
            dwOption: id,
            ..Default::default()
        }),
    );
    let mut size = size_of::<INTERNET_PER_CONN_OPTION_LISTW>() as u32;
    let mut list = INTERNET_PER_CONN_OPTION_LISTW {
        dwSize: size,
        dwOptionCount: options.0.len() as u32,
        pOptions: options.0.as_mut_ptr(),
        ..Default::default()
    };
    // SAFETY: list points to the fixed array above throughout this synchronous
    // query. WinINet returns a DWORD followed by three optional UTF-16 strings.
    unsafe {
        InternetQueryOptionW(
            None,
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            Some((&raw mut list).cast()),
            &mut size,
        )
        .map_err(|_| UNAVAILABLE)?;
        if size != list.dwSize || list.dwOptionError != 0 || list.dwOptionCount != 4 {
            return Err(UNAVAILABLE);
        }
        let read = |option: &INTERNET_PER_CONN_OPTIONW| {
            let ptr = option.Value.pszValue;
            if ptr.is_null() {
                return Ok(String::new());
            }
            ptr.to_string().map_err(|_| UNAVAILABLE)
        };
        Ok(json!({
            "flags": options.0[0].Value.dwValue,
            "server": read(&options.0[1])?,
            "bypass": read(&options.0[2])?,
            "script": read(&options.0[3])?,
        }))
    }
}

fn dispatch(request: &Value) -> Reply {
    if request.as_object().map(|fields| fields.len()) != Some(2)
        || positive(&request["id"]).is_none()
    {
        return Err("invalid_request");
    }
    match request["op"].as_str() {
        Some("path") => paths(),
        Some("proxy") => proxy(),
        _ => Err("invalid_request"),
    }
}

pub fn serve(input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut line = Vec::new();
    input.take(MAX_REQUEST + 1).read_to_end(&mut line)?;
    if line.len() > MAX_REQUEST as usize || !line.ends_with(b"\n") {
        return Ok(());
    }
    let request: Value = serde_json::from_slice(&line).unwrap_or(Value::Null);
    let id = positive(&request["id"]).unwrap_or(0);
    let result = match dispatch(&request) {
        Ok(data) => json!({"id": id, "ok":true, "data":data}),
        Err(error) => json!({"id": id, "ok":false, "error":error}),
    }
    .to_string();
    if result.len() < MAX_RESPONSE {
        writeln!(output, "{result}")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_write_or_arbitrary_registry_paths_without_echo() {
        for request in [
            json!({"id":1,"op":"write","server":"private"}),
            json!({"id":1,"op":"path","key":"private"}),
            json!({"id":1,"op":"proxy","flags":3}),
            json!({"id":1,"op":"private"}),
            json!({"id":0,"op":"proxy"}),
        ] {
            let mut output = Vec::new();
            serve(format!("{request}\n").as_bytes(), &mut output).unwrap();
            let response: Value = serde_json::from_slice(&output).unwrap();
            assert_eq!(
                response,
                json!({"id":request["id"],"ok":false,"error":"invalid_request"})
            );
        }
    }

    #[test]
    fn never_dispatch_partial_or_oversized_system_requests() {
        for request in [
            "{\"id\":1,\"op\":\"proxy\"}".to_owned(),
            " ".repeat(128) + "\n",
        ] {
            let mut output = Vec::new();
            serve(request.as_bytes(), &mut output).unwrap();
            assert!(output.is_empty());
        }
    }
}
