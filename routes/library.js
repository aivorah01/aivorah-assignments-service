/**
 * /assignments/library - the signed-in teacher's private assignment library
 * (services/teacherLibrary.js). Who the teacher is comes from their sign-in
 * token (middleware/requireTeacher.js), never from the request, so no teacher
 * can list or open another teacher's library.
 *
 *   GET    /assignments/library       -> { items: [summary...] } newest-used first
 *   GET    /assignments/library/:id   -> { item: { ...summary, content } }
 *   DELETE /assignments/library/:id   -> { ok: true }
 *
 * To assign an item again, the app POSTs its content to /assignments with a
 * new dueDate and recipient (plus libraryItemId).
 */
const express = require('express');
const { requireTeacher } = require('../middleware/requireTeacher');
const library = require('../services/teacherLibrary');
const supabase = require('../services/supabase');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.use(requireTeacher);

router.get('/', async (req, res) => {
  try {
    res.json({ items: await library.listLibrary(req.user.id) });
  } catch (err) {
    console.error('[GET /assignments/library]', err.message);
    res.status(500).json({ error: 'Could not load your library' });
  }
});

router.get('/:id', async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  try {
    const item = await library.getLibraryItem(req.user.id, req.params.id);
    if (!item) return res.status(404).json({ error: 'Not found' });
    res.json({ item });
  } catch (err) {
    console.error('[GET /assignments/library/:id]', err.message);
    res.status(500).json({ error: 'Could not open this library item' });
  }
});

router.post('/', async (req, res) => {
  let content = req.body?.content;
  const sourceId = req.body?.sourceAssignmentId;
  const recovering = !content && !!sourceId;
  let assignment;
  if (sourceId) {
    if (!UUID.test(sourceId)) return res.status(404).json({ error: 'Assignment not found.' });
    const { data, error } = await supabase.from('assignments').select(recovering ? '*' : 'id,grade,curriculum')
      .eq('id', sourceId).eq('created_by_id', req.user.id).maybeSingle();
    if (error) return res.status(503).json({ error: 'Could not verify the published assignment.' });
    if (!data) return res.status(404).json({ error: 'Assignment not found.' });
    assignment = data;
    if (recovering) content = library.contentFromAssignment(data);
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)
    || typeof content.title !== 'string' || !content.title.trim() || (!recovering && content.title.length > 200)) {
    return res.status(400).json({ error: 'Enter a title of up to 200 characters.' });
  }
  const id = await library.saveToLibrary({ teacherId: req.user.id, body: { ...content, title: content.title.trim() }, assignment, draft: !assignment, recovering });
  return id ? res.status(201).json({ id }) : res.status(503).json({ error: 'Could not save this template. Please retry.' });
});

router.patch('/:id', async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const { title, note } = req.body ?? {};
  if (typeof title !== 'string' || !title.trim() || title.length > 200 || typeof note !== 'string' || note.length > 8000) {
    return res.status(400).json({ error: 'Check the title and instructions.' });
  }
  try {
    const item = await library.updateLibraryItem(req.user.id, req.params.id, { title: title.trim(), note });
    return item ? res.json({ item }) : res.status(404).json({ error: 'Not found' });
  } catch (err) {
    return err.code === '23505' ? res.status(409).json({ error: 'This template already exists in your library.' })
      : res.status(500).json({ error: 'Could not save template changes.' });
  }
});

router.delete('/:id', async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  try {
    const removed = await library.deleteLibraryItem(req.user.id, req.params.id);
    if (!removed) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /assignments/library/:id]', err.message);
    res.status(500).json({ error: 'Could not remove this library item' });
  }
});

module.exports = router;
