/**
 * DTO for typing indicator WebSocket events
 */
export class TypingEventDto {
  chatId: string;
  userId: string;
  displayName: string;
  isTyping: boolean; // true when typing starts, false when stops
}
