/**
 * A teacher's private assignment library (table teacher_assignment_library).
 *
 * Every assignment a teacher creates through POST /assignments is also kept
 * here: the same body, minus who/when it was assigned to. Assigning it again
 * later (to a new student, or the class) re-sends that content to POST
 * /assignments with a new due date and recipient. One row per distinct
 * content per teacher: the same content again bumps times_assigned.
 */
const crypto = require('crypto');
const supabase = require('./supabase');

// Per-assignment fields: who it goes to and when - not part of the reusable content.
const NOT_CONTENT = new Set([
  'dueDate', 'startDate', 'studentId', 'studentName', 'createdById', 'createdByRole',
  // re-rendered from interactiveQuiz on every POST /assignments
  'interactiveQuizHtml',
  // marks a re-assign from the library; not content
  'libraryItemId',
]);

function contentFromBody(body) {
  return Object.fromEntries(Object.entries(body || {}).filter(([k, v]) => !NOT_CONTENT.has(k) && v !== undefined));
}

function contentFromAssignment(row) {
  return {
    title: row.title, subject: row.subject, chapter: row.chapter, grade: row.grade, curriculum: row.curriculum,
    type: row.type, note: row.note, questions: row.questions, documentUrl: row.document_url, documentUrls: row.document_urls,
    successCriteria: row.success_criteria, taskSteps: row.task_steps, quizQuestions: row.quiz_questions,
    centralIdea: row.central_idea, linesOfInquiry: row.lines_of_inquiry, learnerProfile: row.learner_profile,
    atlSkill: row.atl_skill, keyConcept: row.key_concept, interactiveQuiz: row.interactive_quiz, requireReasoning: row.require_reasoning,
  };
}

// Same JSON whatever the key order, so equal content always hashes the same.
function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

const hashContent = (content) => crypto.createHash('sha256').update(stableStringify(content)).digest('hex');

/**
 * Keep a teacher-created assignment in their library (or count it again).
 * Never throws: the assignment itself was already created.
 */
async function saveToLibrary({ teacherId, body, assignment, draft = false, recovering = false }) {
  if (!teacherId) return null;
  try {
    const content = contentFromBody(body);
    const contentHash = hashContent(content);
    const now = new Date().toISOString();
    const find = (column, value) => supabase
      .from('teacher_assignment_library')
      .select('id, times_assigned')
      .eq('teacher_id', teacherId)
      .eq(column, value)
      .maybeSingle();
    const count = async existing => {
      if (!draft && !recovering) {
        const { error } = await supabase.from('teacher_assignment_library')
          .update({ times_assigned: (existing.times_assigned ?? 0) + 1, last_assigned_at: now })
          .eq('id', existing.id).eq('teacher_id', teacherId);
        if (error) throw error;
      }
      return existing.id;
    };
    if (recovering && assignment) {
      const source = await find('source_assignment_id', assignment.id);
      if (source.error) throw source.error;
      if (source.data) return source.data.id;
    }
    if (assignment && /^[0-9a-f-]{36}$/i.test(String(body?.libraryItemId || ''))) {
      const source = await find('id', body.libraryItemId);
      if (source.error) throw source.error;
      if (source.data) return await count(source.data);
    }
    const lookup = await find('content_hash', contentHash);
    if (lookup.error) throw lookup.error;
    if (lookup.data) return await count(lookup.data);
    const { data, error } = await supabase.from('teacher_assignment_library').insert({
      teacher_id: teacherId,
      title: String(content.title || assignment?.title || 'Untitled').trim(),
      type: content.type || assignment?.type || 'assignment',
      subject: content.subject || assignment?.subject || null,
      chapter: content.chapter || assignment?.chapter || null,
      grade: assignment?.grade || content.grade || null,
      curriculum: assignment?.curriculum || content.curriculum || null,
      content,
      content_hash: contentHash,
      source_assignment_id: assignment?.id || null,
      ...(draft ? { times_assigned: 0 } : {}),
      last_assigned_at: now,
    }).select('id').single();
    if (error?.code === '23505') {
      const concurrent = await find('content_hash', contentHash);
      if (concurrent.data) return await count(concurrent.data);
    }
    if (error) throw error;
    return data.id;
  } catch (err) {
    console.log(JSON.stringify({ svc: 'assignments', evt: 'library.save', ok: false, reason: err.message }));
    return null;
  }
}

const SUMMARY = 'id, title, type, subject, chapter, grade, curriculum, times_assigned, created_at, last_assigned_at, description:content->>note';

async function listLibrary(teacherId) {
  const { data, error } = await supabase
    .from('teacher_assignment_library')
    .select(SUMMARY)
    .eq('teacher_id', teacherId)
    .order('last_assigned_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// One item with its full content - only if it belongs to this teacher.
async function getLibraryItem(teacherId, id) {
  const { data, error } = await supabase
    .from('teacher_assignment_library')
    .select(`${SUMMARY}, content`)
    .eq('id', id)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function deleteLibraryItem(teacherId, id) {
  const { data, error } = await supabase
    .from('teacher_assignment_library')
    .delete()
    .eq('id', id)
    .eq('teacher_id', teacherId)
    .select('id');
  if (error) throw error;
  return (data || []).length > 0;
}

async function updateLibraryItem(teacherId, id, { title, note }) {
  const current = await getLibraryItem(teacherId, id);
  if (!current) return null;
  const content = { ...current.content, title, note };
  const { data, error } = await supabase.from('teacher_assignment_library')
    .update({ title, content, content_hash: hashContent(content) })
    .eq('id', id).eq('teacher_id', teacherId).select(SUMMARY).maybeSingle();
  if (error) throw error;
  return data;
}

module.exports = {
  contentFromBody, contentFromAssignment, stableStringify, hashContent,
  saveToLibrary, listLibrary, getLibraryItem, deleteLibraryItem, updateLibraryItem,
};
