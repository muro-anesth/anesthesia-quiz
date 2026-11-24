const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const counts = require('../src/lib/historicalQuestionCounts.json');
const audit = require('../quiz-data/2026-review.json');

test('2026 published questions agree with annual totals, source audit and X3 instructions', () => {
  const published = ['a', 'b'].flatMap(part => {
    const {year, questions} = require(`../quiz-data/2026${part}/quiz.json`);
    assert.equal(counts['2026'][part], questions.length);
    return questions.map(q => ({...q, year, id: `${year}-${q.qnum}`}));
  });
  assert.equal(new Set(published.map(q => q.id)).size, published.length);
  assert.deepEqual(published.map(q => q.id).sort(), audit.questions.map(q => q.id).sort());
  assert.equal(audit.officialAnswerVerified, false);
  assert.deepEqual(audit.learningAdaptations.questionIds, ['2026b-21', '2026b-33', '2026b-39', '2026b-49']);
  for (const q of published) {
    assert.deepEqual(Object.keys(q.choices).sort(), ['a', 'b', 'c', 'd', 'e']);
    assert.ok(/^[a-e]{1,3}$/.test(q.answer));
    assert.equal(new Set(q.answer).size, q.answer.length);
    assert.doesNotMatch(q.stem, /【学習用改変】/, q.id);
    assert.doesNotMatch(q.explanation, /【学習用改変】/, q.id);
    if (!audit.learningAdaptations.questionIds.includes(q.id)) {
      assert.match(q.explanation, /^【推定正答・独自解説】/);
    }
    assert.equal(q.explanation.split('\n\n').length, 2);
    assert.ok(q.explanation.length < 500, q.id);
    if (q.answer.length > 1) assert.ok(q.stem.includes(`${q.answer.length}つ選べ`), q.id);
    const entry = audit.questions.find(entry => entry.id === q.id);
    assert.equal(q.answer, entry.answer);
    assert.ok(entry.sources.length && entry.sources.every(url => url.startsWith('https://')), q.id);
    if (q.is_image_question) assert.ok(fs.existsSync(`public/quiz-images/${q.year}/${q.main_image}`), q.id);
  }
  assert.deepEqual(published.filter(q => q.answer.length === 3).map(q => [q.id, q.answer]), [
    ['2026a-59', 'bcd'], ['2026b-57', 'abc'],
  ]);
});
