import { describe, it, expect } from 'vitest';
import {
  analyzeRole,
  draftReply,
  parseCompensation,
  RECRUITER_KEYWORDS,
} from '../src/services/analyzer.js';
import type { MessageData } from '../../../shared/types.js';

describe('analyzer.ts', () => {
  describe('parseCompensation', () => {
    it('returns null when no compensation is mentioned', () => {
      expect(parseCompensation('no salary mentioned here')).toBeNull();
    });

    it('parses $250K (uppercase K)', () => {
      expect(parseCompensation('paying $250K total')).toBe(250);
    });

    it('parses $250k (lowercase k)', () => {
      expect(parseCompensation('paying $250k total')).toBe(250);
    });

    it('parses $250,000 full amount', () => {
      expect(parseCompensation('salary $250,000 per year')).toBe(250);
    });

    it('parses €200k and converts to USD', () => {
      expect(parseCompensation('€200k base salary')).toBe(220);
    });

    it('parses £180K and converts to USD', () => {
      expect(parseCompensation('£180K OTE')).toBe(229);
    });

    it('returns null for bare 250K with no currency symbol (avoids false positives)', () => {
      expect(parseCompensation('250K total comp')).toBeNull();
    });

    it('returns null for bare-K non-comp numbers like "500k users"', () => {
      expect(parseCompensation('platform serving 500k users')).toBeNull();
    });

    it('takes the max when equity and salary both appear (equity before base)', () => {
      expect(
        parseCompensation('equity worth $50k and base salary of $250k'),
      ).toBe(250);
    });

    it('parses €200,000 full Euro amount', () => {
      expect(parseCompensation('€200,000 annual salary')).toBe(220);
    });

    it('ignores small numbers that are not compensation', () => {
      expect(parseCompensation('team of $5 developers')).toBeNull();
    });

    it('applies below-threshold penalty for Euro comp converted to USD', () => {
      // €150k * 1.10 = 165K USD, below 200K default threshold
      expect(parseCompensation('€150k base')).toBe(165);
    });

    it('returns null for implausibly large amounts like funding ($5,000,000)', () => {
      expect(parseCompensation('raised $5,000,000 in funding')).toBeNull();
    });
  });

  describe('RECRUITER_KEYWORDS', () => {
    it('should contain expected keywords', () => {
      expect(RECRUITER_KEYWORDS).toContain('opportunity');
      expect(RECRUITER_KEYWORDS).toContain('senior');
      expect(RECRUITER_KEYWORDS).toContain('staff');
      expect(RECRUITER_KEYWORDS).toContain('rust');
    });

    it('should not contain bare "go" (use word-boundary matching instead)', () => {
      expect(RECRUITER_KEYWORDS).not.toContain('go');
      expect(RECRUITER_KEYWORDS).toContain('golang');
    });
  });

  describe('analyzeRole', () => {
    const baseMessage: MessageData = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      sender: {
        name: 'Jane Smith',
        title: 'Senior Technical Recruiter at TechCorp',
        company: 'TechCorp',
      },
      content: '',
      timestamp: '2026-03-26T17:00:00Z',
    };

    it('should return high confidence for Go/Rust roles', () => {
      const message = {
        ...baseMessage,
        content:
          'We are hiring Senior Backend Engineers with Go experience. Remote position paying $250K.',
      };

      const result = analyzeRole(message);

      expect(result.is_match).toBe(true);
      expect(result.confidence).toBeGreaterThan(0.7);
      expect(result.suggested_reply_type).toBe('lets_talk');
    });

    it('should return moderate confidence for general backend roles without seniority', () => {
      const message = {
        ...baseMessage,
        sender: {
          ...baseMessage.sender,
          title: 'Technical Recruiter at TechCorp',
        }, // Neutral title without seniority
        content: 'We have a Backend Engineer position available.',
      };

      const result = analyzeRole(message);

      // Backend tech matches (0.3) but no seniority level specified
      expect(result.confidence).toBe(0.3);
      expect(result.reasons).toContain('Backend mentioned');
    });

    it('should return low confidence for frontend roles', () => {
      const message = {
        ...baseMessage,
        content:
          'We are looking for a Senior Frontend Developer with React experience.',
      };

      const result = analyzeRole(message);

      expect(result.is_match).toBe(false);
      expect(result.suggested_reply_type).toBe('not_interested');
    });

    it('should detect PHP/WordPress and reject', () => {
      const message = {
        ...baseMessage,
        content:
          'Looking for a PHP developer with WordPress experience for a consulting project.',
      };

      const result = analyzeRole(message);

      expect(result.is_match).toBe(false);
      expect(result.confidence).toBeLessThan(0.6);
    });

    it('should detect consulting agencies', () => {
      const message = {
        ...baseMessage,
        sender: {
          ...baseMessage.sender,
          title: 'Recruiter at Staffing Solutions Inc',
        },
        content:
          'We have a contract position available for a backend developer.',
      };

      const result = analyzeRole(message);

      expect(result.is_match).toBe(false);
    });

    it('should check compensation threshold', () => {
      const message = {
        ...baseMessage,
        content: 'Senior Backend Engineer position. Budget is $180K.',
      };

      const result = analyzeRole(message);

      expect(result.is_match).toBe(false);
      expect(result.confidence).toBeLessThan(0.6);
    });

    it('should parse full-dollar format $250,000', () => {
      const message = {
        ...baseMessage,
        content: 'Senior Backend Engineer. Salary is $250,000.',
      };
      const result = analyzeRole(message);
      expect(result.reasons).toContain('Compensation $250K meets threshold');
    });

    it('should parse Euro compensation €220k and convert to USD', () => {
      const message = {
        ...baseMessage,
        content: 'Senior Backend Engineer. Base salary €220k.',
      };
      const result = analyzeRole(message);
      // €220k * 1.10 = 242K USD, above 200K threshold
      expect(result.reasons).toContain('Compensation $242K meets threshold');
    });

    it('should parse GBP compensation £160K and convert to USD', () => {
      const message = {
        ...baseMessage,
        content: 'Senior Backend Engineer. OTE £160K.',
      };
      const result = analyzeRole(message);
      // £160k * 1.27 = 203K USD, above 200K threshold
      expect(result.reasons).toContain('Compensation $203K meets threshold');
    });

    it('should apply penalty when Euro comp converts below USD threshold', () => {
      const message = {
        ...baseMessage,
        content: 'Senior Backend Engineer. Base salary €150k.',
      };
      const result = analyzeRole(message);
      // €150k * 1.10 = 165K USD, below 200K threshold
      expect(result.reasons).toContain(
        'Compensation $165K below $200K threshold',
      );
    });

    it('should pick base salary over equity when both appear (max wins)', () => {
      const message = {
        ...baseMessage,
        content:
          'Senior Backend Engineer. Equity worth $50k; base salary $250k.',
      };
      const result = analyzeRole(message);
      expect(result.reasons).toContain('Compensation $250K meets threshold');
    });

    it('should not match bare-K numbers as compensation', () => {
      const message = {
        ...baseMessage,
        content: 'Backend role at a platform serving 500k users.',
      };
      const result = analyzeRole(message);
      expect(result.reasons.some((r) => r.includes('Compensation'))).toBe(
        false,
      );
    });

    it('should not treat large funding amounts as compensation', () => {
      const message = {
        ...baseMessage,
        content: 'We raised $5,000,000 in Series A funding.',
      };
      const result = analyzeRole(message);
      expect(result.reasons.some((r) => r.includes('Compensation'))).toBe(
        false,
      );
    });

    it('should detect Rust keyword and boost score', () => {
      const message = {
        ...baseMessage,
        content: 'We need a Rust engineer for our distributed systems team.',
      };

      const result = analyzeRole(message);

      expect(result.reasons).toContain('Rust mentioned');
      expect(result.confidence).toBeGreaterThan(0);
    });

    it('should return tell_me_more for medium confidence', () => {
      const message = {
        ...baseMessage,
        content: 'We have a senior backend role available. Remote position.',
      };

      const result = analyzeRole(message);

      expect(result.confidence).toBeGreaterThan(0.4);
      expect(result.confidence).toBeLessThanOrEqual(0.7);
      expect(result.suggested_reply_type).toBe('tell_me_more');
    });

    it('should detect staff/principal level in title', () => {
      const message = {
        ...baseMessage,
        sender: { ...baseMessage.sender, title: 'Staff Engineer Recruiter' },
        content: 'We have a staff level position',
      };

      const result = analyzeRole(message);

      expect(result.reasons).toContain('Staff/Principal level role');
    });

    it('should detect consulting in title as agency', () => {
      const message = {
        ...baseMessage,
        sender: { ...baseMessage.sender, title: 'Consulting Manager' },
        content: 'We have a golang backend role',
      };

      const result = analyzeRole(message);

      expect(result.reasons).toContain(
        'Agency/consulting role - lower priority',
      );
    });

    it('should detect location preference for charlotte', () => {
      const message = {
        ...baseMessage,
        content: 'Backend role in Charlotte, NC',
      };

      const result = analyzeRole(message);

      expect(result.reasons).toContain(
        'Location matches preference (Remote/Charlotte, NC)',
      );
    });

    it('should use word-boundary matching for "go" to avoid false positives', () => {
      const message = {
        ...baseMessage,
        content:
          'We are looking for someone with good communication skills. Goals include team collaboration.',
      };

      const result = analyzeRole(message);

      // "go" appears as substring in "good" and "goals" but should NOT match
      expect(result.reasons).not.toContain('Go mentioned');
    });

    it('should match "go" as a standalone word', () => {
      const message = {
        ...baseMessage,
        content: 'We need a Go developer for our backend services.',
      };

      const result = analyzeRole(message);

      expect(result.reasons).toContain('Go mentioned');
    });

    it('should use word-boundary matching for short non-go keywords', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'We need a C developer for embedded systems.',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['C'],
          avoidKeywords: [],
          locations: ['Remote'],
          minCompensation: 100000,
        },
      };
      const result = analyzeRole(message);
      expect(result.reasons).toContain('C mentioned');
    });

    it('should not match short keyword as substring', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'cloud computing services available',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['C'],
          avoidKeywords: [],
          locations: ['Remote'],
          minCompensation: 100000,
        },
      };
      const result = analyzeRole(message);
      expect(result.reasons).not.toContain('C mentioned');
    });

    it('should score mid-level role when minSeniority threshold allows it', () => {
      const message: MessageData = {
        ...baseMessage,
        sender: {
          name: 'Jane Smith',
          title: 'Technical Recruiter',
          company: 'TechCorp',
        },
        content: 'We have a mid-level backend engineer position available.',
        criteria: {
          minSeniority: 'mid',
          preferredTechStack: ['Go'],
          avoidKeywords: [],
          locations: ['Remote'],
          minCompensation: 100000,
        },
      };
      const result = analyzeRole(message);
      expect(result.reasons).toContain('Mid/Junior level role');
    });

    it('should handle missing sender title gracefully', () => {
      const message = {
        ...baseMessage,
        sender: { ...baseMessage.sender, title: '' },
        content: 'Senior backend role',
      };

      expect(() => analyzeRole(message)).not.toThrow();
    });
  });

  describe('analyzeRole with custom criteria', () => {
    const baseMessage: MessageData = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      sender: {
        name: 'Jane Smith',
        title: 'Senior Technical Recruiter',
        company: 'TechCorp',
      },
      content: '',
      timestamp: '2026-03-26T17:00:00Z',
    };

    it('should use custom tech stack', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'We need a Python developer for our data pipeline.',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['Python', 'Java'],
          avoidKeywords: ['PHP'],
          locations: ['Remote'],
          minCompensation: 150000,
        },
      };

      const result = analyzeRole(message);
      expect(result.reasons).toContain('Python mentioned');
    });

    it('should use custom compensation threshold', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'Senior role paying $160K.',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['Python'],
          avoidKeywords: [],
          locations: ['Remote'],
          minCompensation: 150000,
        },
      };

      const result = analyzeRole(message);
      expect(result.reasons).toContain('Compensation $160K meets threshold');
    });

    it('should use custom avoid keywords', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'We need a COBOL developer.',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['Python'],
          avoidKeywords: ['COBOL'],
          locations: ['Remote'],
          minCompensation: 100000,
        },
      };

      const result = analyzeRole(message);
      expect(result.reasons).toContain('Contains non-preferred keywords');
    });

    it('should use custom locations', () => {
      const message: MessageData = {
        ...baseMessage,
        content: 'Senior Python role in Austin, TX.',
        criteria: {
          minSeniority: 'senior',
          preferredTechStack: ['Python'],
          avoidKeywords: [],
          locations: ['Austin'],
          minCompensation: 100000,
        },
      };

      const result = analyzeRole(message);
      expect(result.reasons).toContain('Location matches preference (Austin)');
    });

    it('should cap tech stack score at 0.6', () => {
      const message: MessageData = {
        ...baseMessage,
        sender: { name: 'Jane Smith', title: 'Recruiter', company: 'TechCorp' },
        content: 'We need Python, Java, Ruby, and Elixir experience.',
        criteria: {
          minSeniority: 'principal',
          preferredTechStack: ['Python', 'Java', 'Ruby', 'Elixir'],
          avoidKeywords: [],
          locations: [],
          minCompensation: 0,
        },
      };

      const result = analyzeRole(message);
      // 4 techs * 0.3 = 1.2, but capped at 0.6
      expect(result.confidence).toEqual(0.6);
    });
  });

  describe('draftReply', () => {
    const mockMessage: MessageData = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      sender: {
        name: 'Jane Smith',
        title: 'Senior Recruiter at TechCorp',
        company: 'TechCorp',
      },
      content: 'We have a Senior Go Engineer role',
      timestamp: '2026-03-26T17:00:00Z',
    };

    it('should draft polite decline', () => {
      const reply = draftReply('not_interested', mockMessage);

      expect(reply).toContain('Thanks');
      expect(reply).toContain("doesn't align");
      expect(reply).toBeDefined();
    });

    it('should draft questions for more info', () => {
      const reply = draftReply('tell_me_more', mockMessage);

      expect(reply).toContain('learn more');
      expect(reply).toBeDefined();
    });

    it('should draft meeting request with dynamic times', () => {
      const suggestedTimes = [
        '2026-03-30T14:00:00.000Z',
        '2026-03-30T18:00:00.000Z',
        '2026-03-31T14:00:00.000Z',
      ];

      const reply = draftReply('lets_talk', mockMessage, suggestedTimes);

      expect(reply).toContain('schedule a call');
      expect(reply).toContain('ET');
    });

    it('should handle lets_talk with no suggested times', () => {
      const reply = draftReply('lets_talk', mockMessage);

      expect(reply).toContain('schedule a call');
      expect(reply).toContain('check my calendar');
    });

    it('should return generic reply for unknown choice', () => {
      const reply = draftReply('unknown_choice' as any, mockMessage);
      expect(reply).toBe('Thanks for reaching out!');
    });

    it('should use custom criteria in not_interested reply', () => {
      const messageWithCriteria: MessageData = {
        ...mockMessage,
        criteria: {
          minSeniority: 'staff',
          preferredTechStack: ['Python', 'Java'],
          avoidKeywords: [],
          locations: [],
          minCompensation: 150000,
        },
      };
      const reply = draftReply('not_interested', messageWithCriteria);

      expect(reply).toContain('Staff+ Engineer roles in Python/Java');
    });

    it('should use default criteria when none provided', () => {
      const reply = draftReply('not_interested', mockMessage);

      expect(reply).toContain(
        'Senior+ Engineer roles in Go/Rust/Distributed Systems/Backend',
      );
    });
  });
});
