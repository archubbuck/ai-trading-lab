import { test, expect } from '@playwright/test';
import { clerk } from '@clerk/testing/playwright';
import { fixtureEmail, roles } from './settings.mjs';

test('unsigned session cannot access paper books',async({request})=>{
  expect((await request.get('/api/paper-books')).status()).toBe(403);
});

for(const [role,capabilities] of Object.entries(roles)){
  test(role+' has only its configured privileges',async({page})=>{
    await page.goto('/');
    await clerk.signIn({page,emailAddress:fixtureEmail(role)});
    const session=await page.request.get('/api/auth/session');
    expect(session.status()).toBe(200);
    expect(await session.json()).toMatchObject({signedIn:true,local:false});
    const books=await page.request.get('/api/paper-books');
    expect(books.status()).toBe(200);
    expect(await books.json()).toMatchObject({
      capabilities:{canManage:capabilities.canManage,canPropose:capabilities.canPropose}
    });
    expect((await page.request.get('/api/scheduled-evaluations')).status()).toBe(capabilities.canReview?200:403);
  });
}
