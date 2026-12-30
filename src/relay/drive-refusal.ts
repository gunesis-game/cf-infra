/** The channel `drive` does not do what a launcher asked for. The status is the answer. */
export class DriveRefusal extends Error {
  /** 401 and 403: not allowed. 409: the file was changed. 507: full. Every other one: not available now, or a wrong request. */
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
