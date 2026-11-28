import AuthControls from './auth-controls.jsx';
import './style.css';export const metadata={title:'Trading Lab',description:'Reproducible strategy research and simulation'};export default function Layout({children}){return <html lang="en"><body><AuthControls/>{children}</body></html>}
