// The vendored UI controls of the Planning screens (phase 0.8-5a): Untitled UI React (MIT) on React Aria Components
// (Apache-2.0), styled with prefixed Tailwind utilities on Saldo's tokens. Sources and licences: docs/third-party-ui.md.
// The stylesheet is imported here, so it ships only with the screens that use these controls.
import './ui.css';

export { Tabs, TabList, Tab, TabPanel, TabSwipe } from './Tabs';
export { Input, AmountInput } from './Input';
export { Select, type SelectOption } from './Select';
export { Switch } from './Switch';
export { SegmentedControl, type Segment } from './SegmentedControl';
export { DatePicker, Calendar } from './DatePicker';
export { Badge } from './Badge';
// The overview receipt page only (phase 0.9-3d): Kokonut UI's Receipt Printer (MIT), adapted.
export { ReceiptPrinter, type ReceiptPrinterProps } from './ReceiptPrinter';
