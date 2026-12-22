# Concave AI lead intake (replaces Make.com)

One Cloudflare Worker. On every Contact form or Pricing pop-up submission it
emails the team, sends the sender a personalized confirmation from
hello@theconcaveai.com, and adds a row to the Notion CRM.

## One-time setup

1. **Resend (email sending).** Create a free account at resend.com, add the
   domain theconcaveai.com, and add the DNS records it shows (SPF, DKIM).
   Create an API key.
2. **Notion CRM.** Use your existing database (for example "Concave AI
   Inbound CRM"). The Worker reads its columns and fills the ones it finds
   (Name, Email, Company, Description, Date Added, and Job title, Plan,
   Requirement, Source, Page, Status if you add them); anything without a
   column is written into the page body. Create an integration at
   notion.so/my-integrations, copy its token, then open the database page and
   use ... > Connections to add the integration. The database ID is the 32
   character id in the database URL, before the "?v=".
3. **Deploy** (from this folder):
   ```
   npx wrangler login
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put NOTION_TOKEN
   npx wrangler secret put NOTION_DATABASE_ID
   npx wrangler deploy
   ```
   Wrangler prints the Worker URL. Set TEAM_EMAILS in wrangler.toml first.
4. Put that URL in `CONTACT_WEBHOOK_URL` on contact/index.html and in the
   pop-up script of pricing/index.html, then push.

Logs: `npx wrangler tail`. Free tiers (Cloudflare Workers, Resend, Notion)
cover this volume.
