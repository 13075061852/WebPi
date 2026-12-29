//! Some WinUI Paint builds repeat empty custom colour tiles indefinitely
//! during a subtree cache request. Trimming the returned tree is too late.
//! Check only the host path and the immediate popup children. Never visit
//! the items in a palette, even for a shallow inspection or a text probe.
use super::Reader;
use crate::Target;
use windows::{
    core::Result,
    Win32::{
        Foundation::{E_ABORT, HWND, S_OK},
        UI::Accessibility::{IUIAutomationElement as Element, IUIAutomationTreeWalker as Walker},
    },
};

fn marker(class: &str, id: &str) -> bool {
    matches!(
        id,
        "ColorSpectrum" | "HexTextBox" | "ColorGrid" | "CustomColorGrid"
    ) || class.ends_with(".ColorSpectrum")
}

#[derive(Default)]
struct Probe {
    nodes: usize,
    popup: bool,
    populated: bool,
}

fn scan(walker: &Walker, parent: &Element, level: usize, probe: &mut Probe) -> Result<bool> {
    unsafe {
        let mut child = walker.GetFirstChildElement(parent);
        loop {
            let node = match child {
                Ok(node) => node,
                Err(error) if error.code() == S_OK => return Ok(false),
                Err(error) => return Err(error),
            };
            probe.nodes += 1;
            if probe.nodes > 96 {
                return Err(E_ABORT.into());
            }
            let class = node.CurrentClassName()?.to_string();
            let found = match (level, class.as_str()) {
                (0, "Microsoft.UI.Content.DesktopChildSiteBridge")
                | (1, "InputSiteWindowClass") => scan(walker, &node, level + 1, probe)?,
                (2, "Popup" | "ContentDialog") => {
                    probe.popup = true;
                    scan(walker, &node, 3, probe)?
                }
                (3, _) => {
                    probe.populated = true;
                    marker(&class, &node.CurrentAutomationId()?.to_string())
                }
                _ => false,
            };
            if found {
                return Ok(true);
            }
            child = walker.GetNextSiblingElement(&node);
        }
    }
}

impl Reader {
    pub(crate) fn check_paint(&self, target: &Target) -> std::result::Result<(), &'static str> {
        if target.class != "MSPaintApp" {
            return Ok(());
        }
        let probe = || unsafe {
            let root = self.client.ElementFromHandle(HWND(target.hwnd as _))?;
            let mut state = Probe::default();
            let colors = scan(&self.client.ControlViewWalker()?, &root, 0, &mut state)?;
            // While the flyout animates in, its items may not exist yet.
            // Do not begin a subtree request on an unpopulated popup.
            Ok::<_, windows::core::Error>(colors || (state.popup && !state.populated))
        };
        match probe() {
            Ok(false) => Ok(()),
            Ok(true) => Err("paint_dialog"),
            // An incomplete probe must not lead to an unbounded retry.
            Err(_) => Err("observation_blocked"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identify_color_popup_without_localized_labels_or_color_tiles() {
        assert!(marker("TextBox", "HexTextBox"));
        assert!(marker(
            "Microsoft.UI.Xaml.Controls.Primitives.ColorSpectrum",
            ""
        ));
        assert!(marker("GridView", "ColorGrid"));
        assert!(!marker("Button", "SecondaryButton"));
        assert!(!marker("TextBox", "FileName"));
    }
}
