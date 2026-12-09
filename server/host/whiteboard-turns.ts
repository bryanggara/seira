/** The boards a bot claimed during its turn in a conversation, so the claims end with that turn. */
export interface WhiteboardTurns {
  noteClaim(botId: string, threadId: string, boardId: string): void;
  end(botId: string, threadId: string): void;
}

export function createWhiteboardTurns(clear: (boardId: string, botId: string) => void): WhiteboardTurns {
  const claimed = new Map<string, Set<string>>();
  const key = (botId: string, threadId: string) => `${botId}\u0000${threadId}`;
  return {
    noteClaim(botId, threadId, boardId) {
      const mark = key(botId, threadId);
      const boards = claimed.get(mark) ?? new Set<string>();
      boards.add(boardId);
      claimed.set(mark, boards);
    },
    end(botId, threadId) {
      const mark = key(botId, threadId);
      const boards = claimed.get(mark);
      if (!boards) return;
      claimed.delete(mark);
      for (const boardId of boards) clear(boardId, botId);
    },
  };
}
