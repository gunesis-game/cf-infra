/** A folder `cf-infra` in the user's Google Drive, as Google lists it. */
export interface DriveFolder {
  readonly id: string;
  /** When it was made, as RFC 3339, which sorts as text. */
  readonly createdTime: string;
}
