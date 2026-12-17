/** A call to Google, with the token of the user and the time that is left for the message. */
export interface DriveCall {
  (url: string, init?: RequestInit): Promise<Response>;
}
