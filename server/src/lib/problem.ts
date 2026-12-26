/** Something the caller has to know about. The message is for people: what went wrong, and what to do. */
export class Problem extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "Problem";
    this.statusCode = statusCode;
    this.code = code;
  }
}
