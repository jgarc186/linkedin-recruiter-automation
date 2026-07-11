import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  initDatabase,
  saveMessage,
  getMessage,
  updateMessageStatus,
  cleanupDatabase,
  getDatabaseStats,
} from '../src/db/database.js';
import type {
  WebhookMessagePayload,
  AnalysisResult,
} from '../../../shared/types.js';

// Mock better-sqlite3
vi.mock('better-sqlite3', () => {
  const mockPrepare = vi.fn();
  const mockRun = vi.fn();
  const mockGet = vi.fn();
  const mockAll = vi.fn();
  const mockClose = vi.fn();
  const mockExec = vi.fn();

  return {
    default: vi.fn().mockImplementation(() => ({
      prepare: mockPrepare.mockReturnValue({
        run: mockRun,
        get: mockGet,
        all: mockAll,
      }),
      exec: mockExec,
      close: mockClose,
    })),
  };
});

describe('database.ts', () => {
  const mockPayload: WebhookMessagePayload = {
    message_id: 'msg_001',
    thread_id: 'thread_001',
    sender: {
      name: 'Jane Smith',
      title: 'Senior Recruiter',
      company: 'TechCorp',
    },
    content: 'We have a Go position',
    timestamp: '2026-03-26T17:00:00Z',
  };

  const mockAnalysis: AnalysisResult = {
    is_match: true,
    confidence: 0.85,
    reasons: ['Go experience mentioned'],
    suggested_reply_type: 'lets_talk',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('initDatabase', () => {
    it('should create database with schema', () => {
      const db = initDatabase(':memory:');
      expect(db).toBeDefined();
      expect(db.exec).toHaveBeenCalled();
    });

    it('should accept custom path', () => {
      const db = initDatabase('/custom/path.db');
      expect(db).toBeDefined();
    });
  });

  describe('saveMessage', () => {
    it('should save message data', () => {
      const mockDb = {
        prepare: vi.fn().mockReturnValue({
          run: vi.fn(),
        }),
      } as any;

      saveMessage(mockDb, mockPayload, mockAnalysis);

      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('INSERT OR IGNORE'),
      );
    });
  });

  describe('getMessage', () => {
    it('should return message data', () => {
      const mockRow = {
        id: 'msg_001',
        thread_id: 'thread_001',
        sender_name: 'Jane Smith',
        is_match: 1,
      };

      const mockDb = {
        prepare: vi.fn().mockReturnValue({
          get: vi.fn().mockReturnValue(mockRow),
        }),
      } as any;

      const result = getMessage(mockDb, 'msg_001');

      expect(result).toEqual(mockRow);
    });

    it('should return null for non-existent message', () => {
      const mockDb = {
        prepare: vi.fn().mockReturnValue({
          get: vi.fn().mockReturnValue(undefined),
        }),
      } as any;

      const result = getMessage(mockDb, 'non_existent');

      expect(result).toBeNull();
    });
  });

  describe('updateMessageStatus', () => {
    it('should update message status', () => {
      const mockRun = vi.fn();
      const mockDb = {
        prepare: vi.fn().mockReturnValue({
          run: mockRun,
        }),
      } as any;

      updateMessageStatus(mockDb, 'msg_001', 'approved');

      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE messages'),
      );
      expect(mockRun).toHaveBeenCalledWith('approved', 'msg_001');
    });
  });

  describe('getDatabaseStats', () => {
    it('should return row counts and computed size in bytes', () => {
      const counts = [{ count: 5 }, { count: 2 }, { count: 3 }];
      let call = 0;
      const mockDb = {
        prepare: vi.fn().mockReturnValue({
          get: vi.fn(() => counts[call++]),
        }),
        pragma: vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(4096),
      } as any;

      const stats = getDatabaseStats(mockDb);

      expect(stats).toEqual({
        messageCount: 5,
        pendingReplyCount: 2,
        deliveredReplyCount: 3,
        pageCount: 100,
        pageSize: 4096,
        sizeBytes: 409600,
      });
      expect(mockDb.pragma).toHaveBeenCalledWith('page_count', {
        simple: true,
      });
      expect(mockDb.pragma).toHaveBeenCalledWith('page_size', {
        simple: true,
      });
    });
  });

  describe('cleanupDatabase', () => {
    function makeMockDb(counts: number[]) {
      let call = 0;
      const deleteMessagesRun = vi.fn().mockReturnValue({ changes: 4 });
      const deletePendingRepliesRun = vi.fn().mockReturnValue({ changes: 3 });
      const exec = vi.fn();
      const prepare = vi.fn((sql: string) => {
        if (sql.startsWith('DELETE FROM messages')) {
          return { run: deleteMessagesRun };
        }
        if (sql.startsWith('DELETE FROM pending_replies')) {
          return { run: deletePendingRepliesRun };
        }
        return { get: () => ({ count: counts[call++] }) };
      });
      const pragma = vi.fn().mockReturnValue(1);
      return {
        db: { prepare, pragma, exec } as any,
        deleteMessagesRun,
        deletePendingRepliesRun,
        exec,
      };
    }

    it('should delete stale rows with the retention cutoff, VACUUM, and return before/after stats', () => {
      const { db, deleteMessagesRun, deletePendingRepliesRun, exec } =
        makeMockDb([10, 5, 4, 6, 5, 1]);

      const result = cleanupDatabase(db, 30);

      expect(deleteMessagesRun).toHaveBeenCalledWith('-30 days');
      expect(deletePendingRepliesRun).toHaveBeenCalledWith('-30 days');
      expect(exec).toHaveBeenCalledWith('VACUUM');
      expect(result.deletedMessages).toBe(4);
      expect(result.deletedPendingReplies).toBe(3);
      expect(result.statsBefore.messageCount).toBe(10);
      expect(result.statsAfter.messageCount).toBe(6);
    });

    it('should default retentionDays to 30 when omitted', () => {
      const { db, deleteMessagesRun } = makeMockDb([0, 0, 0, 0, 0, 0]);

      cleanupDatabase(db);

      expect(deleteMessagesRun).toHaveBeenCalledWith('-30 days');
    });

    it('should clamp a negative retentionDays to 0', () => {
      const { db, deleteMessagesRun } = makeMockDb([0, 0, 0, 0, 0, 0]);

      cleanupDatabase(db, -5);

      expect(deleteMessagesRun).toHaveBeenCalledWith('-0 days');
    });

    it('should truncate a fractional retentionDays', () => {
      const { db, deleteMessagesRun } = makeMockDb([0, 0, 0, 0, 0, 0]);

      cleanupDatabase(db, 12.9);

      expect(deleteMessagesRun).toHaveBeenCalledWith('-12 days');
    });
  });
});
