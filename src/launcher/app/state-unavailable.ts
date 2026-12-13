/** Saved data could not be brought back to the app. If the app does not catch this, it is the answer to the request. */
export class StateUnavailable extends Error {
  override readonly name = 'StateUnavailable';
  readonly status: 403 | 503;

  constructor(status: 403 | 503) {
    super(status === 403 ? 'This user may not see the data.' : 'The data cannot be reached now.');
    this.status = status;
  }
}
