import { initBotId } from 'botid/client/core';

initBotId({
  protect: [
    { path: '/api/auth/register', method: 'POST', advancedOptions: { checkLevel: 'basic' } },
    { path: '/api/auth/resend-verification', method: 'POST', advancedOptions: { checkLevel: 'basic' } },
    { path: '/api/auth/verify-email', method: 'POST', advancedOptions: { checkLevel: 'basic' } },
    { path: '/api/auth/callback/credentials', method: 'POST', advancedOptions: { checkLevel: 'basic' } },
    { path: '/api/auth/signin/*', method: 'POST', advancedOptions: { checkLevel: 'basic' } },
  ],
});
