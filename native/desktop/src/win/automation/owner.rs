//! UIA trees may cross process boundaries. A hosted process must supply a
//! native child HWND under the selected root before its virtual controls are
//! eligible. A reported PID, window title or class by itself is not proof.
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        GetAncestor, GetClassNameW, GetWindowThreadProcessId, IsChild, IsWindowVisible, GA_PARENT,
        GA_ROOT,
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Owner {
    root: HWND,
    pub(super) anchor: HWND,
    pub(super) pid: u32,
}

impl Owner {
    pub(super) fn root(root: HWND, pid: u32) -> Self {
        Self {
            root,
            anchor: root,
            pid,
        }
    }

    pub(super) fn live(self) -> bool {
        let mut actual = 0;
        unsafe {
            GetWindowThreadProcessId(self.anchor, Some(&mut actual)) != 0
                && actual == self.pid
                && IsWindowVisible(self.anchor).as_bool()
                && GetAncestor(self.anchor, GA_ROOT) == self.root
        }
    }

    pub(super) fn accepts_target(self, hwnd: HWND) -> bool {
        hwnd == HWND::default() || hwnd == self.anchor
    }

    pub(super) fn child(self, hwnd: HWND, pid: u32) -> Option<Self> {
        self.checked_child(hwnd, pid, |child| {
            child.live() && unsafe { IsChild(self.anchor, hwnd).as_bool() }
        })
        .or_else(|| self.winui_bridge(hwnd, pid))
    }

    // WinUI (e.g. Paint) exposes visible virtual controls under a hidden
    // input site. Keep their visible bridge as the anchor. A direct action
    // on the hidden HWND still fails the native handle check in check_live.
    fn winui_bridge(self, hwnd: HWND, pid: u32) -> Option<Self> {
        if hwnd.is_invalid() || pid == 0 || pid != self.pid || pid == std::process::id() {
            return None;
        }
        let mut actual = 0;
        unsafe {
            if GetWindowThreadProcessId(hwnd, Some(&mut actual)) == 0
                || actual != pid
                || IsWindowVisible(hwnd).as_bool()
                || !IsChild(self.anchor, hwnd).as_bool()
                || GetAncestor(hwnd, GA_PARENT) != self.anchor
                || GetAncestor(hwnd, GA_ROOT) != self.root
                || !self.live()
            {
                return None;
            }
            let mut parent = [0u16; 128];
            let mut child = [0u16; 128];
            let a = GetClassNameW(self.anchor, &mut parent) as usize;
            let b = GetClassNameW(hwnd, &mut child) as usize;
            winui_input_site(&parent[..a], &child[..b]).then_some(self)
        }
    }

    fn checked_child(
        self,
        hwnd: HWND,
        pid: u32,
        verify: impl FnOnce(Self) -> bool,
    ) -> Option<Self> {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        if self.accepts_target(hwnd) {
            return (pid == self.pid).then_some(self);
        }
        let next = Self {
            root: self.root,
            anchor: hwnd,
            pid,
        };
        (!hwnd.is_invalid() && verify(next)).then_some(next)
    }
}

fn winui_input_site(parent: &[u16], child: &[u16]) -> bool {
    child
        .iter()
        .copied()
        .eq("InputSiteWindowClass".encode_utf16())
        && parent
            .iter()
            .copied()
            .eq("Microsoft.UI.Content.DesktopChildSiteBridge".encode_utf16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_winui_input_sites_require_the_exact_native_class_pair() {
        let wide = |s: &str| s.encode_utf16().collect::<Vec<_>>();
        let parent = wide("Microsoft.UI.Content.DesktopChildSiteBridge");
        let child = wide("InputSiteWindowClass");
        assert!(winui_input_site(&parent, &child));
        assert!(!winui_input_site(&parent, &wide("Edit")));
        assert!(!winui_input_site(&wide("Window"), &child));
        assert!(!winui_input_site(&parent, &wide("InputSiteWindowClass2")));
        assert!(!winui_input_site(&child, &parent));
    }

    #[test]
    fn a_transparent_input_site_is_never_a_read_or_write_target() {
        let bridge = Owner::root(HWND(1 as _), 11);
        assert!(bridge.accepts_target(HWND::default()));
        assert!(bridge.accepts_target(bridge.anchor));
        assert!(!bridge.accepts_target(HWND(2 as _)));
    }

    #[test]
    fn only_verified_native_children_may_cross_process_boundaries() {
        let root = Owner::root(HWND(1 as _), 11);
        let candidate = HWND(2 as _);
        let absent = HWND::default();
        assert_eq!(root.checked_child(absent, 11, |_| false), Some(root));
        assert_eq!(root.checked_child(absent, 22, |_| true), None);
        assert_eq!(root.checked_child(root.anchor, 22, |_| true), None);
        assert_eq!(root.checked_child(candidate, 22, |_| false), None);
        let child = root
            .checked_child(candidate, 22, |owner| owner.root == root.root)
            .unwrap();
        assert_eq!(child.checked_child(absent, 22, |_| false), Some(child));
        assert_eq!(child.checked_child(absent, 11, |_| true), None);
        assert_eq!(child.checked_child(absent, 33, |_| true), None);
        assert_eq!(child.checked_child(candidate, 0, |_| true), None);
    }
}
