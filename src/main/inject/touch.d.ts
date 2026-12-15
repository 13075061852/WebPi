// Only present in the isolated preview document when touch emulation is active.
interface Window {
  __haloTouchOn?: boolean;
  __haloTouchInstalled?: boolean;
  __haloTouchCancel?: () => void;
}
