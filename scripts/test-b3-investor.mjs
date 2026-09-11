import 'dotenv/config';
import { B3InvestorClient, investorConfigSchema } from '../dist/contexts/investor/b3-client.js';
const config = investorConfigSchema.safeParse(process.env);
if (!config.success) {
  console.error('Missing or invalid B3 settings:', config.error.issues.map(i => i.path.join('.')).join(', '));
  process.exitCode = 1;
} else {
  try { console.log(await new B3InvestorClient(config.data).healthcheck()); }
  catch (error) { console.error(error instanceof Error ? error.message : 'B3 validation failed'); process.exitCode = 1; }
}
