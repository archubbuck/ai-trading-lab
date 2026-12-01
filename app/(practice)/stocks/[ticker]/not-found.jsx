import Link from 'next/link';
import '../stocks.css';

export default function StockNotFound() {
  return <section className="practice-card stocks">
    <h1>Stock not found</h1>
    <p>Check the ticker or search by company name.</p>
    <Link href="/stocks">Back to Stocks</Link>
  </section>;
}
