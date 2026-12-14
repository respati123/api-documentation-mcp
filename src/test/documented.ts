// A request must document its responses. Tests use these so their requests pass that rule.
export const documentedResponses = [
  { statusCode: '200', description: 'Request accepted', content: [{ mediaType: 'application/json', schema: '{}', example: '{"ok":true}' }] },
  { statusCode: '401', description: 'Authentication is missing or invalid', content: [{ mediaType: 'application/json', schema: '{}', example: '{"code":"UNAUTHORIZED"}' }] },
]

export function withResponses(request: Record<string, unknown>): Record<string, unknown> {
  return { responses: documentedResponses, ...request }
}
