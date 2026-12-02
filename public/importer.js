// Turns plain text into exam questions. Shared by the teacher page and tests.
//
// Format (blank lines optional):
//   1. What is the SI unit of force?
//   a) Joule
//   b) Newton
//   c) Watt
//   Answer: b
//
//   2. State Newton's first law. [5 marks]
//
// - A question starts with a number: "1.", "1)", "Q1.", "Q1:", "Question 1 -".
// - Options start with a letter: "a)", "(a)", "A.", "A)". 2 or more options = multiple choice.
// - Correct option: an "Answer: b" / "Ans: B" / "Correct: Newton" line, or "*" at the end of the option.
// - Marks: "[2 marks]" or "(2 marks)" in the question, or a "Marks: 2" line. Default 1 (MCQ) or 5 (written).
// - No options = written-answer question.
(function (root) {
  function parseQuestions(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const qRe = /^\s*(?:q(?:uestion)?\s*)?(\d+)\s*[.):\-]\s*(.*)$/i;
    const optRe = /^\s*\(?([a-h])\s*[.)\]:]\s*(.+)$/i;
    const ansRe = /^\s*(?:ans(?:wer)?|correct(?:\s+answer)?|key)\s*[:\-.=]\s*(.+)$/i;
    const marksLineRe = /^\s*marks?\s*[:\-=]\s*(\d+(?:\.\d+)?)\s*$/i;
    const marksInRe = /[\[(]\s*(\d+(?:\.\d+)?)\s*marks?\s*[\])]/i;
    const starRe = /\s*(\*+|\(correct\)|\[correct\]|✓|✔)\s*$/i;

    const raw = [];
    let cur = null;
    lines.forEach((line, i) => {
      const ln = i + 1;
      if (!line.trim()) return;
      let m;
      if ((m = line.match(qRe))) {
        cur = { num: m[1], line: ln, text: [m[2]], options: [], correct: null, answerText: null, marks: null };
        raw.push(cur);
        return;
      }
      if (!cur) { cur = { num: String(raw.length + 1), line: ln, text: [], options: [], correct: null, answerText: null, marks: null }; raw.push(cur); }
      if ((m = line.match(ansRe))) { cur.answerText = m[1].trim(); return; }
      if ((m = line.match(marksLineRe))) { cur.marks = Number(m[1]); return; }
      if ((m = line.match(optRe)) && (cur.options.length > 0 || m[1].toLowerCase() === 'a')) {
        let t = m[2].trim();
        if (starRe.test(t)) { t = t.replace(starRe, '').trim(); cur.correct = cur.options.length; }
        cur.options.push(t);
        return;
      }
      if (cur.options.length) cur.options[cur.options.length - 1] += ' ' + line.trim();
      else cur.text.push(line.trim());
    });

    const questions = [], errors = [];
    for (const r of raw) {
      let text = r.text.join('\n').trim();
      let marks = r.marks;
      const mm = text.match(marksInRe);
      if (mm) { if (marks === null) marks = Number(mm[1]); text = text.replace(marksInRe, '').trim(); }
      const label = `Question ${r.num} (line ${r.line})`;
      if (!text) { errors.push(`${label}: the question text is empty.`); continue; }
      if (r.options.length === 1) { errors.push(`${label}: has only one option. Add at least two, or remove it to make a written question.`); continue; }
      if (r.options.length >= 2) {
        let correct = r.correct;
        if (r.answerText !== null) {
          const a = r.answerText.replace(/^[(\[]|[)\].]$/g, '').trim();
          if (/^[a-h]$/i.test(a)) correct = a.toLowerCase().charCodeAt(0) - 97;
          else {
            const idx = r.options.findIndex((o) => o.toLowerCase() === a.toLowerCase());
            if (idx >= 0) correct = idx;
            else { errors.push(`${label}: answer “${r.answerText}” does not match any option.`); continue; }
          }
        }
        if (correct === null) { errors.push(`${label}: no correct answer. Add a line like “Answer: b”.`); continue; }
        if (correct >= r.options.length) { errors.push(`${label}: answer “${r.answerText}” is not one of its ${r.options.length} options.`); continue; }
        questions.push({ type: 'mcq', text, options: r.options, correct, marks: marks > 0 ? marks : 1 });
      } else {
        questions.push({ type: 'text', text, marks: marks > 0 ? marks : 5 });
      }
    }
    return { questions, errors };
  }

  const SAMPLE = `1. What is the SI unit of force?
a) Joule
b) Newton
c) Watt
d) Pascal
Answer: b

2. Which quantity is a vector? [2 marks]
A. Speed
B. Mass
C. Velocity *
D. Energy

3. State Newton's first law of motion with one example. [5 marks]`;

  root.QuestionImporter = { parseQuestions, SAMPLE };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.QuestionImporter;
})(typeof window !== 'undefined' ? window : globalThis);
