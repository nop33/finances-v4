export class ParseError extends Error {
  readonly row: number;

  constructor(row: number, message: string) {
    super(`row ${row}: ${message}`);
    this.name = 'ParseError';
    this.row = row;
  }
}
