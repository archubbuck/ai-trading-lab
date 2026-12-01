import { localDemo } from '../../lib/access.mjs';
import { PracticeLayout } from './practice-client.jsx';
import '@accelerate/ui/theme.css';
import './practice.css';

export default function Layout({ children }) {
  return <PracticeLayout offline={localDemo() || process.env.VERCEL_ENV === 'preview'}>{children}</PracticeLayout>;
}
