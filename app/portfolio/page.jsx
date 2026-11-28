import {localDemo} from '../../lib/access.mjs';
import PortfolioClient from './portfolio-client.jsx';

export const dynamic='force-dynamic';
export default function Page(){
 return <PortfolioClient offline={localDemo()}/>;
}
