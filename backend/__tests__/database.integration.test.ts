import { describe, it, expect, beforeEach } from 'vitest';
import {
  initDatabase,
  saveMessage,
  getMessage,
  updateMessageStatus,
  cleanupDatabase,
  getDatabaseStats,
} from '../src/db/database.js';
import { savePendingReply, getPendingReplies } from '../src/db/database.js';
import type {
  WebhookMessagePayload,
  AnalysisResult,
  WebhookReplyPayload,
} from '../../../shared/types.js';
import type Database from 'better-sqlite3';

describe('database integration tests (real SQLite)', () => {
  let db: Database.Database;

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
    db = initDatabase(':memory:');
  });

  describe('messages table', () => {
    it('should save and retrieve a message', () => {
      saveMessage(db, mockPayload, mockAnalysis);
      const result = getMessage(db, 'msg_001');

      expect(result).not.toBeNull();
      expect(result!.id).toBe('msg_001');
      expect(result!.thread_id).toBe('thread_001');
      expect(result!.sender_name).toBe('Jane Smith');
      expect(result!.sender_company).toBe('TechCorp');
      expect(result!.content).toBe('We have a Go position');
      expect(result!.is_match).toBe(1);
      expect(result!.confidence).toBe(0.85);
      expect(result!.status).toBe('pending');
    });

    it('should return null for non-existent message', () => {
      expect(getMessage(db, 'non_existent')).toBeNull();
    });

    it('should ignore duplicate message_id (INSERT OR IGNORE)', () => {
      saveMessage(db, mockPayload, mockAnalysis);

      // Save again with different analysis — should be ignored
      const differentAnalysis: AnalysisResult = {
        is_match: false,
        confidence: 0.1,
        reasons: ['Not a match'],
        suggested_reply_type: 'not_interested',
      };
      saveMessage(db, mockPayload, differentAnalysis);

      const result = getMessage(db, 'msg_001');
      // Original data should be preserved
      expect(result!.confidence).toBe(0.85);
      expect(result!.is_match).toBe(1);
    });

    it('should update message status', () => {
      saveMessage(db, mockPayload, mockAnalysis);
      updateMessageStatus(db, 'msg_001', 'replied');

      const result = getMessage(db, 'msg_001');
      expect(result!.status).toBe('replied');
    });

    it('should reject invalid status values via CHECK constraint', () => {
      saveMessage(db, mockPayload, mockAnalysis);

      expect(() => {
        updateMessageStatus(db, 'msg_001', 'invalid_status');
      }).toThrow();
    });
  });

  describe('pending_replies table', () => {
    const mockReply: WebhookReplyPayload = {
      message_id: 'msg_001',
      thread_id: 'thread_001',
      user_choice: 'lets_talk',
      drafted_reply: 'Hi Jane, thanks for reaching out!',
      suggested_times: ['2026-03-30T14:00:00.000Z', '2026-03-30T18:00:00.000Z'],
    };

    it('should save and retrieve a pending reply', () => {
      savePendingReply(db, mockReply);

      const replies = getPendingReplies(db);
      expect(replies).toHaveLength(1);
      expect(replies[0].message_id).toBe('msg_001');
      expect(replies[0].thread_id).toBe('thread_001');
      expect(replies[0].user_choice).toBe('lets_talk');
      expect(replies[0].drafted_reply).toBe(
        'Hi Jane, thanks for reaching out!',
      );
      expect(replies[0].suggested_times).toEqual([
        '2026-03-30T14:00:00.000Z',
        '2026-03-30T18:00:00.000Z',
      ]);
    });

    it('should mark replies as delivered after retrieval', () => {
      savePendingReply(db, mockReply);

      const first = getPendingReplies(db);
      expect(first).toHaveLength(1);

      const second = getPendingReplies(db);
      expect(second).toHaveLength(0);
    });

    it('should handle replies without suggested_times', () => {
      const replyNoTimes: WebhookReplyPayload = {
        message_id: 'msg_002',
        thread_id: 'thread_002',
        user_choice: 'not_interested',
        drafted_reply: 'Thanks but no thanks',
      };

      savePendingReply(db, replyNoTimes);

      const replies = getPendingReplies(db);
      expect(replies).toHaveLength(1);
      expect(replies[0].suggested_times).toBeUndefined();
    });

    it('should return multiple pending replies in order', () => {
      savePendingReply(db, mockReply);
      savePendingReply(db, {
        ...mockReply,
        message_id: 'msg_002',
        thread_id: 'thread_002',
      });

      const replies = getPendingReplies(db);
      expect(replies).toHaveLength(2);
      expect(replies[0].message_id).toBe('msg_001');
      expect(replies[1].message_id).toBe('msg_002');
    });
  });

  describe('getDatabaseStats', () => {
    it('should report row counts and a positive size', () => {
      saveMessage(db, mockPayload, mockAnalysis);
      savePendingReply(db, {
        message_id: 'msg_001',
        thread_id: 'thread_001',
        user_choice: 'lets_talk',
        drafted_reply: 'Hi Jane!',
      });

      const stats = getDatabaseStats(db);

      expect(stats.messageCount).toBe(1);
      expect(stats.pendingReplyCount).toBe(1);
      expect(stats.deliveredReplyCount).toBe(0);
      expect(stats.pageCount).toBeGreaterThan(0);
      expect(stats.pageSize).toBeGreaterThan(0);
      expect(stats.sizeBytes).toBe(stats.pageCount * stats.pageSize);
    });
  });

  describe('cleanupDatabase', () => {
    function backdate(
      table: 'messages' | 'pending_replies',
      id: string | number,
      daysAgo: number,
    ): void {
      db.prepare(
        `UPDATE ${table} SET created_at = datetime('now', ?) WHERE id = ?`,
      ).run(`-${daysAgo} days`, id);
    }

    it('deletes resolved messages older than the retention window, keeps recent and pending ones', () => {
      saveMessage(
        db,
        { ...mockPayload, message_id: 'old_replied' },
        mockAnalysis,
      );
      updateMessageStatus(db, 'old_replied', 'replied');
      backdate('messages', 'old_replied', 35);

      saveMessage(
        db,
        { ...mockPayload, message_id: 'recent_replied' },
        mockAnalysis,
      );
      updateMessageStatus(db, 'recent_replied', 'replied');
      backdate('messages', 'recent_replied', 5);

      saveMessage(
        db,
        { ...mockPayload, message_id: 'old_pending' },
        mockAnalysis,
      );
      backdate('messages', 'old_pending', 90);

      const result = cleanupDatabase(db, 30);

      expect(result.deletedMessages).toBe(1);
      expect(getMessage(db, 'old_replied')).toBeNull();
      expect(getMessage(db, 'recent_replied')).not.toBeNull();
      expect(getMessage(db, 'old_pending')).not.toBeNull();
    });

    it('deletes delivered pending_replies older than the retention window, keeps recent and undelivered ones', () => {
      savePendingReply(db, {
        message_id: 'msg_a',
        thread_id: 'thread_a',
        user_choice: 'lets_talk',
        drafted_reply: 'old delivered',
      });
      savePendingReply(db, {
        message_id: 'msg_b',
        thread_id: 'thread_b',
        user_choice: 'lets_talk',
        drafted_reply: 'recent delivered',
      });

      // getPendingReplies marks every currently-undelivered row as delivered,
      // so msg_c is saved afterward to stay undelivered.
      getPendingReplies(db);

      savePendingReply(db, {
        message_id: 'msg_c',
        thread_id: 'thread_c',
        user_choice: 'lets_talk',
        drafted_reply: 'old undelivered',
      });

      const rows = db
        .prepare('SELECT id, message_id FROM pending_replies')
        .all() as Array<{ id: number; message_id: string }>;
      const idFor = (messageId: string) =>
        rows.find((r) => r.message_id === messageId)!.id;

      backdate('pending_replies', idFor('msg_a'), 40);
      backdate('pending_replies', idFor('msg_c'), 40);

      const statsBefore = getDatabaseStats(db);
      expect(statsBefore.deliveredReplyCount).toBe(2);
      expect(statsBefore.pendingReplyCount).toBe(1);

      const result = cleanupDatabase(db, 30);

      expect(result.deletedPendingReplies).toBe(1);
      const statsAfter = getDatabaseStats(db);
      expect(statsAfter.deliveredReplyCount).toBe(1);
      expect(statsAfter.pendingReplyCount).toBe(1);
    });

    it('defaults retentionDays to 30 and runs VACUUM without error', () => {
      saveMessage(db, mockPayload, mockAnalysis);
      expect(() => cleanupDatabase(db)).not.toThrow();
    });
  });
});
