/** What the Worker of the relay is told at delivery, for Google Drive. Only this Worker has them. */
export interface DriveSecrets {
  /** Of the Google OAuth client of the type web application. */
  readonly GOOGLE_DRIVE_CLIENT_ID: string;
  readonly GOOGLE_DRIVE_CLIENT_SECRET: string;
  /** 32 random bytes in base64, for sealing the tokens of Google. */
  readonly DRIVE_SEAL_KEY: string;
  /** Where Google sends the browser back to: the launcher on the user's computer. */
  readonly DRIVE_RETURN: string;
}
