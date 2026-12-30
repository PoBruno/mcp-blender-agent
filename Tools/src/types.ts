/**
 * Tool result contract — every MCP tool returns this shape.
 */
export type ToolResult<T = unknown> = {
  ok: boolean;
  data?: T;
  /** Stringified IDs the agent passes to the next tool. */
  refs?: Record<string, string | string[]>;
  /** Free-form hints to the agent, never imperatives. */
  nextSteps?: string[];
  warnings?: string[];
  /** Set when ok=false. Stable code from the error table. */
  errorCode?: string;
  /** Human-readable error explanation (when ok=false). */
  message?: string;
  /** Shown to the model as pictures; never serialised into the JSON text. */
  images?: { data: string; mimeType: string }[];
};

/** Lower-level response from the Blender HTTP layer. */
export type BlenderResponse<T = unknown> = ToolResult<T>;
