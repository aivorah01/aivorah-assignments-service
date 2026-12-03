const express = require('express');
const request = require('supertest');
const { makeSupabaseMock } = require('../helpers/supabaseMock');
const mockDb = makeSupabaseMock();
jest.mock('../../services/supabase', () => mockDb.supabase);
jest.mock('../../services/firebaseAdmin', () => ({ auth: () => ({ verifyIdToken: async () => ({ email: 'teacher@school.test' }) }) }));

const app = express();
app.use(express.json());
app.use('/library', require('../../routes/library'));
const { saveToLibrary } = require('../../services/teacherLibrary');
const owner = '11111111-1111-1111-1111-111111111111';
const id = '22222222-2222-2222-2222-222222222222';
const token = { Authorization: 'Bearer test' };
const content = { title: 'Fractions', note: 'Answer each question.', questions: ['What is a half?'], documentUrl: 'https://files.test/task.pdf' };
const chains = table => mockDb.supabase.from.mock.results.flatMap((result, i) =>
  mockDb.supabase.from.mock.calls[i][0] === table ? [result.value] : []);

beforeEach(() => {
  mockDb.reset();
  jest.clearAllMocks();
  mockDb.setTable('users', { data: { id: owner, email: 'teacher@school.test', role: 'teacher' } });
});

test('explicit drafts are private and do not store assignment dates or recipients', async () => {
  mockDb.setTable('teacher_assignment_library', [{ data: null }, { data: { id } }]);
  const body = { content: { ...content, dueDate: '2026-12-03', studentId: 'student' } };
  expect((await request(app).post('/library').send(body)).status).toBe(401);
  expect((await request(app).post('/library').set(token).send(body)).body).toEqual({ id });
  const inserted = chains('teacher_assignment_library').flatMap(query => query.insert.mock.calls)[0][0];
  expect(inserted).toMatchObject({ teacher_id: owner, times_assigned: 0, content });
  expect(inserted.content).not.toHaveProperty('dueDate');
  expect(inserted.content).not.toHaveProperty('studentId');
});

test('a draft edit preserves saved questions and attachments and is scoped to the owner', async () => {
  mockDb.setTable('teacher_assignment_library', [{ data: { id, content } }, { data: { id, title: 'Ratios' } }]);
  const response = await request(app).patch(`/library/${id}`).set(token).send({ title: 'Ratios', note: 'Show your work.' });
  expect(response.status).toBe(200);
  const [read, write] = chains('teacher_assignment_library');
  expect(read.eq).toHaveBeenCalledWith('teacher_id', owner);
  expect(write.eq).toHaveBeenCalledWith('teacher_id', owner);
  expect(write.update).toHaveBeenCalledWith(expect.objectContaining({ content: { ...content, title: 'Ratios', note: 'Show your work.' } }));
});

test('reassignment increments the original owned template without inserting or replacing its content', async () => {
  mockDb.setTable('teacher_assignment_library', [{ data: { id, times_assigned: 0 } }, { data: null }]);
  await expect(saveToLibrary({ teacherId: owner, body: { ...content, libraryItemId: id, dueDate: '2099-12-01' }, assignment: { id: 'assigned' } })).resolves.toBe(id);
  const [lookup, write] = chains('teacher_assignment_library');
  expect(lookup.eq).toHaveBeenCalledWith('teacher_id', owner);
  expect(lookup.eq).toHaveBeenCalledWith('id', id);
  expect(write.update).toHaveBeenCalledWith(expect.objectContaining({ times_assigned: 1 }));
  expect(write.update.mock.calls[0][0]).not.toHaveProperty('content');
  expect(chains('teacher_assignment_library').every(query => !query.insert.mock.calls.length)).toBe(true);
});

test('a failed library write can be retried only for an assignment the signed-in teacher owns', async () => {
  mockDb.setTable('assignments', { data: null });
  const res = await request(app).post('/library').set(token).send({ content, sourceAssignmentId: id });
  expect(res.status).toBe(404);
  expect(chains('assignments')[0].eq).toHaveBeenCalledWith('created_by_id', owner);
  expect(chains('teacher_assignment_library')).toHaveLength(0);
});

test('restoring a published assignment reuses its saved questions and files', async () => {
  mockDb.setTable('assignments', { data: { id, title: content.title, questions: content.questions, document_url: content.documentUrl,
    due_date: '2099-12-01', student_id: 'past-recipient' } });
  mockDb.setTable('teacher_assignment_library', [{ data: null }, { data: null }, { data: { id } }]);
  expect((await request(app).post('/library').set(token).send({ sourceAssignmentId: id })).status).toBe(201);
  const inserted = chains('teacher_assignment_library').flatMap(query => query.insert.mock.calls)[0][0];
  expect(inserted.content).toMatchObject({ title: content.title, questions: content.questions, documentUrl: content.documentUrl });
  expect(inserted.content).not.toHaveProperty('dueDate');
  expect(inserted.content).not.toHaveProperty('studentId');
});
