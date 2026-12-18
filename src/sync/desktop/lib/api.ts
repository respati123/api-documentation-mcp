export class ApiError extends Error {
  // Plain fields, not parameter properties: Node's strip-only TypeScript (restriflow-dev) cannot run those.
  status: number
  data: unknown

  constructor(message: string, status: number, data: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}
