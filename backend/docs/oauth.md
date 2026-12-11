# Local OAuth setup

Use the [backend environment template](../.env.example) to find the settings, then edit the ignored `backend/.env` created by `npm run setup`. Google and Microsoft app registrations let the providers grant access to the configured mailboxes. The application receives callbacks on your computer.

## Google

1. Create or select a Google Cloud project. Enable Gmail API and Google Calendar API. [Google Cloud Console](https://console.cloud.google.com/)
2. Configure the Google Auth Platform consent screen. For an external app in Testing, add the configured Google mailboxes as test users. Your Workspace administrator may require app approval.
3. Create an OAuth client of type **Web application** and register this authorized redirect URI.

   ```text
   http://localhost:3000/oauth/google/callback
   ```

4. Set the client credentials and the comma-separated mailbox list in `backend/.env`. Set the target to a mailbox in that list if you want to publish to a separate calendar.

   ```dotenv
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   GOOGLE_ACCOUNTS=calendar@example.com,mail@example.com
   GOOGLE_TARGET_ACCOUNT=calendar@example.com
   ```

The backend requests `gmail.modify` for reading, composing, sending, and moving messages to Trash. For development that requires permanent deletion, set `GMAIL_ALLOW_PERMANENT_DELETE=1` in `backend/.env` to request `https://mail.google.com/`. The backend also requests the Google Calendar scopes needed to read primary events and publish to the app-managed calendar. [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

After changing the requested permissions, restart the app and choose **Update permissions** or **Reconnect** in Connections. Each mailbox needs fresh consent even if the scopes are already configured in Google Cloud.

When Google rejects a refresh token, the app pauses Gmail and Calendar work for that mailbox and resumes after you reconnect. Google's refresh tokens for external apps in Testing expire after seven days with these scopes. Check the Google Auth Platform publishing status if accounts repeatedly lose access. [Google token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)

## Microsoft

1. Create or select an Entra app registration whose supported account types cover your Microsoft mailboxes. [Microsoft Entra admin center](https://entra.microsoft.com/)
2. Add a **Web** platform under Authentication and register this redirect URI.

   ```text
   http://localhost:3000/oauth/microsoft/callback
   ```

3. Add delegated Microsoft Graph permissions **User.Read** and **Mail.ReadWrite**. The mail sorter uses this grant to move inbox mail to Deleted Items. Use **Update permissions** in Connections for existing accounts.
4. Create a client secret under Certificates & secrets. Use the secret **Value** and set your tenant and comma-separated mailbox list. The `common` tenant works for registrations that support the corresponding account types.

   ```dotenv
   MICROSOFT_CLIENT_ID=your-application-client-id
   MICROSOFT_CLIENT_SECRET=your-client-secret-value
   MICROSOFT_TENANT=your-directory-tenant-id
   MICROSOFT_ACCOUNTS=mail@example.net
   ```

See [Microsoft Entra redirect URI guidance](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url) for the localhost callback requirements.

## Connect the mailboxes

Restart the native backend or recreate the Compose services after changing configuration. Keep the service running while opening the dashboard's Connections view or running `npm run connect -- address@example.com` from `backend/`. Connect the publishing mailbox first if configured, then connect the others individually. In your browser, choose the requested account and complete consent on the same computer. A URL expires after ten minutes and can be used once. Check the Connections view or `GET /api/accounts` for actual status.

The provider redirect URI must use the exact `PUBLIC_BASE_URL` origin, including its port. If you use a different loopback port, update both provider registrations before reconnecting.
