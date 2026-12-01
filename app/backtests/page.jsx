import {localDemo} from '../../lib/access.mjs';
import BacktestClient from '../backtest-client.jsx';

export const dynamic='force-dynamic';
export default function Page(){
 return <BacktestClient offline={localDemo()}/>;
}
