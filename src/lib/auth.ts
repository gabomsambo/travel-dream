import NextAuth from 'next-auth';
import { DrizzleAdapter } from '@auth/drizzle-adapter';
import Credentials from 'next-auth/providers/credentials';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { users, accounts, sessions, verificationTokens } from '@/db/schema';
import type { Adapter } from 'next-auth/adapters';
import { authConfig } from './auth.config';
import { normalizeEmail } from './auth-email';
import { authorizeCredentials } from './credentials-auth';
import { reclaimLegacyCredentialsAccount, releasePendingRegistration } from './email-verification';

/**
 * Full server-side NextAuth config: the edge-safe base from auth.config.ts plus
 * everything that needs a database.
 *
 * Do NOT import this from middleware — it pulls in Drizzle, libSQL and bcrypt.
 * Middleware builds its own instance from `authConfig` alone. See auth.config.ts.
 */
const adapter = DrizzleAdapter(db, {
  usersTable: users,
  accountsTable: accounts,
  sessionsTable: sessions,
  verificationTokensTable: verificationTokens,
}) as Adapter;

export const { handlers, signIn, signOut, auth } = NextAuth({
  ...authConfig,
  adapter,
  providers: [
    ...authConfig.providers,
    // Credentials lives here rather than in the edge config: `authorize` queries
    // the database and runs bcrypt. It is only ever invoked by the /api/auth
    // route handler in the Node runtime, never by middleware.
    Credentials({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (typeof credentials?.email !== 'string' || typeof credentials?.password !== 'string') {
          throw new Error('Invalid email or password');
        }
        return authorizeCredentials(credentials.email, credentials.password);
      },
    }),
  ],
  callbacks: {
    ...authConfig.callbacks,
    // Needs the database, so it stays out of the edge config.
    async signIn({ user, account, profile }) {
      if (account?.provider === 'google' && user.email) {
        // A pending email sign-up for this address would otherwise block Google
        // with OAuthAccountNotLinked (accounts are not linked by email). Google
        // has proven the address, and a pending row never logged in, so drop it
        // and let Google create the account. A legacy credentials row instead
        // keeps the account and hands it to the address's real owner.
        if (profile?.email_verified === true) {
          const released = await releasePendingRegistration(user.email);
          if (!released) {
            await reclaimLegacyCredentialsAccount(user.email, account);
          }
        }

        // Backfill a Google avatar onto an existing account.
        const [existingUser] = await db
          .select()
          .from(users)
          .where(sql`lower(${users.email}) = ${normalizeEmail(user.email)}`)
          .limit(1);

        if (existingUser && !existingUser.image && user.image) {
          await db
            .update(users)
            .set({ image: user.image, updatedAt: new Date().toISOString() })
            .where(eq(users.id, existingUser.id));
        }
      }
      return true;
    },
  },
  events: {
    async createUser({ user }) {
      console.log(`New user created: ${user.email}`);
    },
  },
});
