const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Open a local document only for a confirmed receipt for the selected conversation. */
export function confirmedRequestDestination(
  receipt: { ok: boolean; conversationId?: string },
  expectedConversationId: string,
): string | null {
  const id = receipt.conversationId;
  if (
    receipt.ok !== true ||
    typeof id !== 'string' ||
    !CONVERSATION_ID.test(id) ||
    id !== expectedConversationId.toLowerCase()
  ) {
    return null;
  }
  return `/messages/${id}`;
}
