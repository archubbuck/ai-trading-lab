import { roleFixtureConnection } from '../../scripts/seed-role-fixtures.mjs';

export const baseURL='http://localhost:3217';
export const tenantId='clerk-e2e-fixtures';

export const roles={
  viewer:{canManage:false,canPropose:false,canReview:false},
  researcher:{canManage:false,canPropose:false,canReview:false},
  'strategy-reviewer':{canManage:false,canPropose:false,canReview:true},
  'risk-admin':{canManage:true,canPropose:false,canReview:false},
  'paper-trader':{canManage:false,canPropose:true,canReview:false}
};

export const fixtureEmail=role=>`trading-lab-${role}+clerk_test@example.com`;

export function settings(env=process.env) {
  const databaseURL=roleFixtureConnection(env);
  const publishableKey=env.CLERK_E2E_PUBLISHABLE_KEY;
  const secretKey=env.CLERK_E2E_SECRET_KEY;
  const frontend=env.CLERK_E2E_FRONTEND_HOST;
  if (!publishableKey?.startsWith('pk_test_') || !secretKey?.startsWith('sk_test_') ||
      !frontend || !/^[a-z0-9-]+\.clerk\.accounts\.dev$/i.test(frontend) ||
      Buffer.from(publishableKey.slice(8),'base64').toString()!==frontend+'$') {
    throw Error('Configure the dedicated Clerk development instance for role tests.');
  }
  return {databaseURL,publishableKey,secretKey};
}
