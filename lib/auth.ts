import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";

// Auth.js names its cookies `__Secure-authjs.*`. A `__Secure-` cookie may carry
// Domain=guuss.com, so any sibling site (guuss.com, math., game., dm., …) could
// plant its own session/state/PKCE cookie here and sign a member in as someone
// else (login CSRF via cookie tossing). `__Host-` cookies are host-only and
// can't be planted from a sibling. Only on https: browsers reject a `__Host-`
// cookie that isn't Secure, and local dev runs on plain http.
const hostOnlyCookies = (process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "").startsWith("https://");
const hostCookie = (name: string) => ({ name: `__Host-authjs.${name}`, options: { secure: true, path: "/" } });

export const {
  auth,
  handlers: { GET, POST },
  signIn,
  signOut,
} = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  ],
  session: {
    strategy: "jwt",
  },
  cookies: hostOnlyCookies
    ? {
        sessionToken: hostCookie("session-token"),
        callbackUrl: hostCookie("callback-url"),
        pkceCodeVerifier: hostCookie("pkce.code_verifier"),
        state: hostCookie("state"),
        nonce: hostCookie("nonce"),
      }
    : undefined,
  callbacks: {
    async signIn({ profile, account }) {
      if (!profile?.email || !account?.providerAccountId) return false;
      // Membership is keyed on the email address, so only accept one Google
      // has verified; otherwise an account claiming a member's address could
      // sign in as them.
      if (profile.email_verified !== true) return false;

      const email = profile.email;
      const googleId = account.providerAccountId;
      const name = (profile.name as string) ?? null;
      const image = (profile.picture as string) ?? null;

      const existing = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
        .limit(1);

      if (existing.length === 0) {
        // Registrations are closed. Existing users can still sign in normally.
        return false;
      }

      // Keep the profile fresh and attach the current Google account to the
      // existing allow-listed email. No account is created here.
      await db.update(users).set({ googleId, name, image }).where(eq(users.id, existing[0].id));

      return true;
    },
    async jwt({ token, account, profile }) {
      // On initial sign in, account and profile will be available
      if (account && profile) {
        const googleId = account.providerAccountId;

        let existing = await db
          .select()
          .from(users)
          .where(eq(users.googleId, googleId))
          .limit(1);

        if (!existing[0] && profile.email) {
          existing = await db
            .select()
            .from(users)
            .where(eq(users.email, String(profile.email).toLowerCase()))
            .limit(1);
        }

        if (existing[0]) {
          token.userId = existing[0].id;
          token.email = existing[0].email;
          token.name = existing[0].name;
          token.picture = existing[0].image;
        }
      } else if (token.email) {
        // On subsequent requests, look up by email
        const existing = await db
          .select()
          .from(users)
          .where(eq(users.email, token.email as string))
          .limit(1);

        if (existing[0]) {
          token.userId = existing[0].id;
          token.name = existing[0].name;
          token.picture = existing[0].image;
        }
      }

      return token;
    },
    async session({ session, token }) {
      if (session.user && token.userId) {
        // @ts-expect-error augment user with id
        session.user.id = token.userId as number;
        session.user.name = token.name;
        session.user.image = token.picture;
      }

      return session;
    },
    authorized({ auth, request }) {
      const { pathname } = request.nextUrl;

      // Public routes
      if (
        pathname === "/" ||
        pathname === "/api/calendar/feed.ics" ||
        pathname.startsWith("/invite")
      ) {
        return true;
      }

      return !!auth;
    },
  },
});
