// Optional: lets Claude read a chat message and pick one action.
// Off unless ANTHROPIC_API_KEY is set (in the shell or in .env). Without a key
// the dashboard uses the rule-based parser in chat.js.
//
// Claude only chooses an action. The server runs it through the same executor
// as every other order, so Claude cannot place an order while another order's
// outcome is unknown, and it never sees a private key.
import Anthropic from '@anthropic-ai/sdk';

try { process.loadEnvFile(new URL('../.env', import.meta.url).pathname); } catch { /* no .env */ }

const MODEL = process.env.ONCE_MODEL ?? 'claude-opus-5-5';
export const llmEnabled = Boolean(process.env.ANTHROPIC_API_KEY);
const client = llmEnabled ? new Anthropic() : null;

const ACTIONS = ['none', 'help', 'status', 'orders', 'explain', 'buy', 'sell',
  'set_size', 'set_stop_loss', 'set_take_profit', 'set_max', 'set_interval', 'risk', 'auto_on', 'auto_off'];

const SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'One or two plain sentences to the user.' },
    action: { type: 'string', enum: ACTIONS },
    arg: { type: 'string', description: 'Number, order id or risk level for the action; empty string if none.' },
  },
  required: ['reply', 'action', 'arg'],
  additionalProperties: false,
};

const SYSTEM = `You are the chat front end of "Once", a trading agent on the HSK Chain testnet that swaps tUSDT and tWHSK on HSKSwap.
Pick exactly one action for each message. You do not execute anything: the server runs the action and shows its own result under your reply.
Actions and their arg:
- status, orders, help: no arg.
- explain: arg is an order id or empty for the latest order.
- buy: arg is the tUSDT amount, or empty for the configured size. sell: sells this session's position, no arg.
- set_size (tUSDT), set_stop_loss (percent), set_take_profit (percent), set_max (max position in tUSDT), set_interval (seconds): arg is a number.
- risk: arg is low, medium or high. auto_on, auto_off: no arg.
- none: the message asks for nothing the agent can do.
Rules: if the state shows an order waiting for the chain, say that a new order will be refused until it resolves, and do not pretend it was placed.
This is a testnet. Never promise profit and never give investment advice. Keep the reply short.`;

export async function interpret(text, stateSummary) {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 2000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Current state:\n${stateSummary}\n\nUser message:\n${text}` }],
  });
  if (response.stop_reason === 'refusal') return { reply: 'Claude declined this message.', action: 'none', arg: '' };
  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock) return { reply: 'No answer from Claude.', action: 'none', arg: '' };
  const out = JSON.parse(textBlock.text);
  if (!ACTIONS.includes(out.action)) out.action = 'none';
  return out;
}

// Map Claude's choice onto the same command objects chat.js produces.
export function toCommand({ action, arg }) {
  const n = Number(String(arg ?? '').replace('%', ''));
  const has = arg !== '' && Number.isFinite(n);
  switch (action) {
    case 'help': case 'status': case 'orders': case 'sell': return { action };
    case 'explain': return { action: 'explain', orderId: arg || undefined };
    case 'buy': return has ? { action: 'buy', sizeUsdt: n } : { action: 'buy' };
    case 'set_size': return has ? { action: 'set', key: 'sizeUsdt', value: n } : { action: 'unknown' };
    case 'set_stop_loss': return has ? { action: 'set', key: 'stopLossPct', value: n } : { action: 'unknown' };
    case 'set_take_profit': return has ? { action: 'set', key: 'takeProfitPct', value: n } : { action: 'unknown' };
    case 'set_max': return has ? { action: 'set', key: 'maxPositionUsdt', value: n } : { action: 'unknown' };
    case 'set_interval': return has ? { action: 'set', key: 'intervalSec', value: Math.max(2, n) } : { action: 'unknown' };
    case 'risk': return ['low', 'medium', 'high'].includes(arg) ? { action: 'risk', level: arg } : { action: 'unknown' };
    case 'auto_on': return { action: 'set', key: 'autoTrade', value: true };
    case 'auto_off': return { action: 'set', key: 'autoTrade', value: false };
    default: return { action: 'none' };
  }
}

export function describeError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'the API key was rejected';
  if (e instanceof Anthropic.RateLimitError) return 'rate limited, try again in a moment';
  if (e instanceof Anthropic.APIError) return `API error ${e.status ?? ''}`.trim();
  return e.message;
}
