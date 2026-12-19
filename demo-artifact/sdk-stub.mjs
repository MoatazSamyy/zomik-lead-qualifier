// The demo page has no Anthropic API client: Claude answers through the page itself.
// extract.ts only needs these error classes by name, to tell an API failure from a bug.
class AnthropicError extends Error {}
class APIError extends AnthropicError {}

const Anthropic = { AnthropicError, APIError };
export default Anthropic;
