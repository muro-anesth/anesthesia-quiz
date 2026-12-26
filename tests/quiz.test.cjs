const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const React = require("react");
const { create, act } = require("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;
function readDailySession(storage) {
  return [...storage.entries()].filter(([key])=>!key.endsWith(':seen')).map(([,value])=>JSON.parse(value)).at(-1);
}
function load(file, mocks, cache = new Map()) {
  const path = require("node:path");
  file = path.resolve(file);
  if(file.endsWith('.json')) return {default:JSON.parse(fs.readFileSync(file,'utf8'))};
  if (cache.has(file)) return cache.get(file);
  const output = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const exports = {};
  cache.set(file, exports);
  const resolve = (id) => {
    if (id in mocks) return mocks[id];
    if (id.startsWith(".") || id.startsWith("@/")) {
      const base = id.startsWith("@/")
        ? path.resolve("src", id.slice(2))
        : path.resolve(path.dirname(file), id);
      const target = [
        base,
        base + ".ts",
        base + ".tsx",
        base + "/index.ts",
      ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (target) return load(target, mocks, cache);
    }
    return require(id);
  };
  class TestDate extends Date {
    static now() {
      return mocks.__now?.() ?? 1800000000000;
    }
  }
  class Audio {
    constructor(src) {
      this.src = "http://localhost" + src;
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
  }
  vm.runInNewContext(output, {
    exports,
    require: resolve,
    crypto: require("node:crypto").webcrypto,
    window: { location: { origin: "http://localhost", replace() {} }, ...mocks.__window },
    console,
    Date: TestDate,
    Audio,
    Promise,
    setTimeout,
  });
  return exports;
}
const q = (id) => ({
  id,
  qnum: Number(id.slice(1)),
  year: "2025a",
  category: "気道管理",
  stem: "問題 " + id,
  choices: { a: "選択肢A", b: "選択肢B" },
  answer: "a",
  explanation: "解説",
});
async function setup(options = {}) {
  const mockAuth = { currentUser: null };
  const storage = options.storage ?? new Map();
  const calls = [],
    questions = { q1: q("q1"), q2: q("q2") };
  let fail = false;
  const starStore = options.starStore ?? new Map();
  const starCalls = [];
  const helpers = {
    getUserProfile: async () => ({
      username: "test",
      role: options.admin ? "admin" : "user",
    }),
    getYears: async () => options.years ?? ["2025a"],
    getCategories: async () => ["気道管理"],
    fetchQuestions: async () => { if (options.starQuestionsLoad) return options.starQuestionsLoad(); return options.starQuestions ?? Object.values(questions); },
    getReviewQueue: async () => ({
      total: 2,
      cards: [{ questionId: "q1" }, { questionId: "q2" }],
    }),
    getNextQuestion: async () => {
      calls.push("random");
      return {
        question: options.empty
          ? null
          : options.question ?? { ...q("q9"), answer: options.multi ? "ab" : "a" },
      };
    },
    saveAttempt: async (...args) => {
      calls.push(args);
      if (fail) throw Error("offline");
      if (options.onSave) return options.onSave(...args);
    },
  };
  Object.assign(helpers, {
    getStats: async () => ({
      total: 2,
      rate: 50,
      recentTotal: 2,
      categories: [{ name: "気道管理", correct: 1, total: 2, rate: 50 }],
      learning: {publicTotal:2,attemptedUnique:2,coverageRate:100,firstAnswered:2,firstCorrect:1,firstRate:50,changedToCorrect:0,excludedAttempts:0,invalidDateQuestions:0,ambiguousFirstQuestions:0,ambiguousLatestQuestions:0},
      categoryLearning: [{name:"気道管理",publicTotal:2,attemptedUnique:2,coverageRate:100,firstAnswered:2,firstCorrect:1,firstRate:50,unscoredInitialQuestions:0}],
      statsError: false,
    }),
    getUsers: async () => [{ uid: "test", username: "test", role: "user" }],
    getQuestionsForYear: async (year) => options.examQuestions?.[year] ?? [
      { ...q(year.endsWith("a") ? "q1" : "q2"), year },
    ],
    saveExamResult: async (uid, result) => calls.push(["exam", result]),
    getExamHistory: async () => [
      {
        id: "e1",
        year: "2025",
        score: 50,
        totalQuestions: 2,
        correctAnswers: 1,
        elapsedSeconds: 0,
        date: { toDate: () => new Date("2026-09-13T12:00:00Z") },
      },
    ],
  });
  const Quiz = load("src/app/quiz/page.tsx", {
    __now: options.now,
    __window: { localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { if (options.storageFails?.()) throw Error('storage unavailable'); storage.set(key, value); },
    }, ...options.browser },
    "@/lib/dailyQuizData": {
      loadDailyQuizData: async () => {
        calls.push('daily-load');
        if (options.dailyLoad) return options.dailyLoad();
        return { questions: options.dailyQuestions ?? [q('q1'),q('q2')], progress: [], attempts: options.dailyAttempts ?? [] };
      },
      getDailyQuizQuestion: async id => {
        calls.push('daily-one:'+id);
        if (options.dailyGet) return options.dailyGet(id);
        return (options.dailyQuestions ?? [q('q1'),q('q2')]).find(q=>q.id===id) ?? null;
      },
    },
    "firebase/auth": {
      onAuthStateChanged: (_, cb) => {
        const change = user => { mockAuth.currentUser = user; return cb(user); };
        if (options.authRef) {
          options.authRef.change = change;
          options.authRef.currentOnly = user => { mockAuth.currentUser = user; };
        }
        change({ uid: options.uid ?? "test" });
        return () => {};
      },
    },
    "@/lib/firebase": { auth: mockAuth, db: {} },
    "@/lib/firebaseHelpers": helpers,
    "@/lib/questionStars": {
      getQuestionStars: async uid => options.starLoad ? options.starLoad(uid) : [...(starStore.get(uid) ?? [])],
      setQuestionStar: async (uid, id, starred) => {
        starCalls.push({uid, id, starred});
        if (options.starSave) await options.starSave(uid, id, starred);
        const ids = new Set(starStore.get(uid) ?? []); if (starred) ids.add(id); else ids.delete(id); starStore.set(uid, ids);
      },
    },
    "@/lib/srs": {
      SRS_OPTIONS: load("src/lib/srs.ts", {}).SRS_OPTIONS,
      automaticRating: load("src/lib/srs.ts", {}).automaticRating,
    },
    "firebase/firestore": {
      doc: (_, c, id) => id,
      getDoc: async (id) => ({
        id,
        exists: () => true,
        data: () => questions[id],
      }),
    },
  }).default;
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(Quiz));
  });
  const text = (n) =>
    typeof n === "string" ? n : (n?.children || []).map(text).join("");
  async function click(label) {
    const button = renderer.root
      .findAllByType("button")
      .find((b) => text(b).includes(label));
    assert.ok(button, label);
    await act(async () => {
      await button.props.onClick();
    });
  }
  return {
    storage,
    calls,
    starCalls,
    starStore,
    renderer,
    button: label => renderer.root.findAllByType('button').find(b => text(b).includes(label)),
    click,
    clickChoice: async (key) => {
      const button=renderer.root.findAllByType('button').find(b=>text(b).startsWith(key.toUpperCase()+'.'));
      assert.ok(button,`Choice ${key}`);
      await act(async()=>button.props.onClick());
    },
    fail: (v) => (fail = v),
    text: () => text(renderer.toJSON()),
    close: async () => act(() => renderer.unmount()),
  };
}
test('live UID switch clears answered daily question and rejects captured old save handler', async () => {
  const authRef = {};
  const s = await setup({ uid: 'alice', authRef });
  await s.click('今日の20問'); await s.clickChoice('a');
  const oldRating = s.button('次の問題 →').props.onClick;
  await act(async () => authRef.change({ uid: 'bob' }));
  assert.match(s.text(), /今日の20問/);
  assert.doesNotMatch(s.text(), /選択肢A|次の問題 →/);
  await act(async () => oldRating());
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  await s.click('今日の20問'); await s.clickChoice('a'); await s.click('次の問題 →');
  assert.equal(s.calls.filter(Array.isArray)[0][0], 'bob');
  await s.close();
});

test('current auth mismatch blocks saving even before observer notification', async () => {
  const authRef = {}; const s = await setup({ uid: 'alice', authRef });
  await s.click('今日の20問'); await s.clickChoice('a');
  authRef.currentOnly({ uid: 'bob' });
  await s.click('次の問題 →');
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  await s.close();
});

test('UID change also discards free-quiz answers and captured exam actions', async () => {
  const authRef = {}; const s = await setup({ uid: 'alice', authRef });
  await s.click('クイズ'); await s.clickChoice('a');
  const oldRating = s.button('次の問題 →').props.onClick;
  await act(async () => authRef.change({ uid: 'bob' }));
  await act(async () => oldRating());
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  assert.doesNotMatch(s.text(), /選択肢A/);
  await s.click('試験モード'); await s.click('2025年度');
  await s.clickChoice('a'); await s.click('結果を見る'); await s.click('B問題へ進む');
  await s.clickChoice('a');
  const oldExamSave = s.button('結果を見る').props.onClick;
  await act(async () => authRef.change({ uid: 'carol' }));
  await act(async () => oldExamSave());
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  assert.doesNotMatch(s.text(), /選択肢A/);
  await s.close();
});

test('old daily load cannot show a question after owner switches away and back', async () => {
  const authRef = {}; let release;
  const wait = new Promise(resolve => { release = resolve; });
  const s = await setup({ uid: 'alice', authRef, dailyLoad: () => wait });
  let pending; await act(async () => { pending = s.button('今日の20問').props.onClick(); });
  await act(async () => authRef.change({ uid: 'bob' }));
  await act(async () => authRef.change({ uid: 'alice' }));
  const before = s.text();
  await act(async () => { release({ questions: [q('q1')], progress: [], attempts: [] }); await pending; });
  assert.equal(s.text(), before);
  assert.equal(s.storage.size, 0);
  await s.close();
});

test('in-flight old-owner save success/failure cannot replace new-owner UI, including A-B-A', async () => {
  for (const [target, fails] of [['bob', false], ['alice', false], ['bob', true], ['alice', true]]) {
    let release; const wait = new Promise(resolve => { release = resolve; });
    const authRef = {}; const s = await setup({ uid: 'alice', authRef, onSave: async () => {
      const result = await wait;
      if (fails) throw Error('old owner offline');
      return result;
    } });
    await s.click('今日の20問'); await s.clickChoice('a');
    const rating = s.button('次の問題 →');
    let pending; await act(async () => { pending = rating.props.onClick(); });
    await act(async () => authRef.change({ uid: 'bob' }));
    if (target === 'alice') await act(async () => authRef.change({ uid: 'alice' }));
    await s.click('今日の20問');
    const before = s.text();
    await act(async () => { release({ isCorrect: true }); await pending; });
    assert.equal(s.text(), before);
    assert.equal(s.calls.filter(Array.isArray).length, 1);
    assert.equal(s.calls.filter(Array.isArray)[0][0], 'alice');
    await s.close();
  }
});

test('stale tab is rejected before server save and offers working home recovery', async () => {
  const storage = new Map();
  const a = await setup({ storage, dailyQuestions: [q('q1')] });
  const b = await setup({ storage, dailyQuestions: [q('q1')] });
  await a.click('今日の20問'); await b.click('今日の20問');
  await a.clickChoice('a'); await a.click('次の問題 →'); await a.click('次の20問');
  await b.clickChoice('a'); await b.click('次の問題 →');
  assert.match(b.text(), /別のタブでセットが変更/);
  assert.equal(b.calls.filter(Array.isArray).length, 0);
  await b.click('次の問題 →');
  assert.equal(b.calls.filter(Array.isArray).length, 0);
  await b.click('ホームに戻る'); await b.click('今日の20問');
  await b.clickChoice('a'); await b.click('次の問題 →');
  assert.match(b.text(), /完了：1 \/ 1問/);
  assert.equal(b.calls.filter(Array.isArray).length, 1);
  await a.close(); await b.close();
});

test('set replacement while save is pending also exposes home recovery', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const storage = new Map(); const s = await setup({ storage, onSave: () => wait });
  await s.click('今日の20問'); await s.clickChoice('a');
  const rating = s.button('次の問題 →');
  let pending; await act(async () => { pending = rating.props.onClick(); });
  const key = [...storage.keys()].find(k => !k.endsWith(':seen'));
  const replacement = JSON.parse(storage.get(key)); replacement.token = 'replacement';
  storage.set(key, JSON.stringify(replacement));
  await act(async () => { release({ isCorrect: true }); await pending; });
  assert.match(s.text(), /別のタブでセットが変更/);
  await s.click('ホームに戻る');
  assert.doesNotMatch(s.text(), /保存または次の問題の読み込みに失敗/);
  await s.close();
});

test('daily loads once, stops at twenty saved answers, and shows actual result', async () => {
  const s=await setup({dailyQuestions:Array.from({length:45},(_,i)=>q('q'+(i+1)))});
  await s.click('今日の20問');
  for(let i=0;i<20;i++){
    assert.match(s.text(),new RegExp(`${i+1} / 20問`));
    await s.clickChoice('a');
    assert.equal(s.calls.filter(Array.isArray).length,i);
    await s.click('次の問題 →');
  }
  assert.match(s.text(),/完了：20 \/ 20問/);
  assert.match(s.text(),/正解 20 \/ 回答済み 20問/);
  assert.equal(s.calls.filter(x=>x==='daily-load').length,1);
  assert.equal(s.calls.filter(x=>x==='random').length,0);
  const saved=s.calls.filter(Array.isArray);
  assert.equal(new Set(saved.map(x=>x[1])).size,20);
  await s.click('ホームに戻る');assert.match(s.text(),/次の20問/);
  await s.click('今日の20問');assert.match(s.text(),/1 \/ 20問/);
  assert.equal(s.calls.filter(x=>x==='daily-load').length,2);
  const next=readDailySession(s.storage);assert.ok(next.ids.every(id=>!saved.some(c=>c[1]===id)));
  const local=JSON.stringify([...s.storage]);
  assert.ok(!local.includes('選択肢'));assert.ok(!local.includes('explanation'));assert.ok(!local.includes('isCorrect'));
  await s.close();
});
test('daily resumes after partial finish/reload, and does not leak progress across UIDs', async()=>{
  const storage=new Map();let s=await setup({storage});
  await s.click('今日の20問');await s.clickChoice('a');await s.click('保存して終了');
  assert.match(s.text(),/途中保存：1 \/ 2問/);await s.close();
  s=await setup({storage});assert.match(s.text(),/続きから/);await s.click('今日の20問');assert.match(s.text(),/2 \/ 2問/);
  await s.clickChoice('a');await s.click('次の問題 →');assert.match(s.text(),/完了：2 \/ 2問/);await s.close();
  s=await setup({storage,uid:'another'});assert.match(s.text(),/始める/);await s.click('今日の20問');assert.match(s.text(),/1 \/ 2問/);await s.close();
});
test('daily retries failed saving with same attempt ID and does not advance',async()=>{
  const s=await setup();await s.click('今日の20問');await s.clickChoice('a');s.fail(true);
  await s.click('次の問題 →');assert.match(s.text(),/失敗しました/);assert.match(s.text(),/1 \/ 2問/);
  assert.equal(readDailySession(s.storage).done.length,0);
  s.fail(false);await s.click('次の問題 →');assert.match(s.text(),/2 \/ 2問/);
  const calls=s.calls.filter(Array.isArray);assert.equal(calls[0][5],calls[1][5]);await s.close();
});
test('daily double starts and rating double clicks cannot duplicate work',async()=>{
  let release;const wait=new Promise(r=>release=r);
  const s=await setup({dailyLoad:async()=>{await wait;return {questions:[q('q1')],progress:[],attempts:[]}}});
  const start=s.renderer.root.findAllByType('button').find(b=>String(b.children).includes('今日の20問'));
  await act(async()=>{const first=start.props.onClick();const second=start.props.onClick();release();await Promise.all([first,second]);});
  assert.equal(s.calls.filter(x=>x==='daily-load').length,1);
  await s.clickChoice('a');
  const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  const rating=s.renderer.root.findAllByType('button').find(b=>text(b).includes('次の問題 →'));
  assert.ok(rating);
  await act(async()=>Promise.all([rating.props.onClick(),rating.props.onClick()]));
  assert.equal(s.calls.filter(Array.isArray).length,1);assert.match(s.text(),/完了：1 \/ 1問/);await s.close();
});
test('daily zero questions and deleted questions finish with actual count',async()=>{
  let s=await setup({dailyQuestions:[]});await s.click('今日の20問');assert.match(s.text(),/出題できる問題はありません/);assert.equal(s.calls.filter(Array.isArray).length,0);await s.close();
  let reads=0;
  s=await setup({dailyGet:async id=>++reads===1?q(id):null});await s.click('今日の20問');
  await s.clickChoice('a');await s.click('次の問題 →');assert.match(s.text(),/完了：1 \/ 1問/);assert.equal(s.calls.filter(Array.isArray).length,1);await s.close();
});
test('daily unfinished question resumes without saving and free quiz remains separate',async()=>{
  const s=await setup();await s.click('今日の20問');const first=readDailySession(s.storage).ids[0];
  await s.click('← ホーム');assert.equal(s.calls.filter(Array.isArray).length,0);
  await s.click('今日の20問');assert.ok(s.text().includes('問題 '+first));await s.click('← ホーム');
  await s.click('クイズ');assert.match(s.text(),/問題 q9/);assert.ok(!s.text().includes('今日の20問 ·'));await s.close();
});
test('daily resumes committed-but-unacknowledged save without a duplicate answer',async()=>{
  const storage=new Map();let s=await setup({storage});await s.click('今日の20問');await s.clickChoice('a');s.fail(true);await s.click('次の問題 →');
  const call=s.calls.filter(Array.isArray)[0];await s.close();
  s=await setup({storage,dailyAttempts:[{id:call[5],questionId:call[1],isCorrect:true,answeredAt:Date.now()}]});
  await s.click('今日の20問');assert.match(s.text(),/2 \/ 2問/);assert.equal(s.calls.filter(Array.isArray).length,0);await s.close();
});
test('daily failed next-item read retries prior save ID without advancing twice',async()=>{
  let failNext=false;const s=await setup({dailyGet:async id=>{if(failNext)throw Error('offline');return q(id)}});
  await s.click('今日の20問');await s.clickChoice('a');failNext=true;await s.click('次の問題 →');assert.match(s.text(),/失敗しました/);
  failNext=false;await s.click('次の問題 →');const calls=s.calls.filter(Array.isArray);assert.equal(calls[0][5],calls[1][5]);
  assert.equal(readDailySession(s.storage).done.length,1);await s.close();
});
test('daily storage failure before start prevents answering; failure after save allows safe retry',async()=>{
  let broken=true;const s=await setup({storageFails:()=>broken});await s.click('今日の20問');assert.match(s.text(),/開始できませんでした/);assert.equal(s.calls.filter(Array.isArray).length,0);
  broken=false;await s.click('今日の20問');await s.clickChoice('a');broken=true;await s.click('次の問題 →');assert.match(s.text(),/失敗しました/);
  broken=false;await s.click('次の問題 →');const saves=s.calls.filter(Array.isArray);assert.equal(saves[0][5],saves[1][5]);assert.match(s.text(),/2 \/ 2問/);await s.close();
});
test('daily answer double click locks first choice and stale rating cannot save next item',async()=>{
  const s=await setup();await s.click('今日の20問');
  const buttons=s.renderer.root.findAllByType('button');
  const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  const a=buttons.find(b=>text(b).startsWith('A.')),b=buttons.find(b=>text(b).startsWith('B.'));
  await act(async()=>{await a.props.onClick();await b.props.onClick();});
  const rate=s.renderer.root.findAllByType('button').find(b=>text(b).includes('次の問題 →'));
  const staleClick=rate.props.onClick;
  await act(async()=>staleClick());
  await act(async()=>staleClick());
  const saves=s.calls.filter(Array.isArray);assert.equal(saves.length,1);assert.equal(saves[0][2],'a');await s.close();
});
test('daily last-item save failure stays answered until successful retry',async()=>{
  const s=await setup({dailyQuestions:[q('q1')]});await s.click('今日の20問');await s.clickChoice('b');s.fail(true);
  await s.click('次の問題 →');assert.ok(!s.text().includes('お疲れさまでした'));assert.match(s.text(),/失敗しました/);
  s.fail(false);await s.click('次の問題 →');assert.match(s.text(),/完了：1 \/ 1問/);assert.match(s.text(),/正解 0 \/ 回答済み 1問/);await s.close();
});
test('daily two-choice answers survive rapid clicks and save exactly once',async()=>{
  const s=await setup({dailyQuestions:[{...q('q1'),answer:'ab'}]});await s.click('今日の20問');
  const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  const buttons=s.renderer.root.findAllByType('button'),a=buttons.find(b=>text(b).startsWith('A.')).props.onClick,b=buttons.find(b=>text(b).startsWith('B.')).props.onClick;
  await act(async()=>{a();b();a();});assert.match(s.text(),/✓ 正解/);
  await s.click('次の問題 →');assert.equal(s.calls.filter(Array.isArray).length,1);assert.equal(s.calls.filter(Array.isArray)[0][2],'ab');await s.close();
});
test('daily JST midnight creates a new local session without erasing yesterday',async()=>{
  const storage=new Map();let s=await setup({storage,now:()=>Date.parse('2026-10-03T14:59:59Z')});await s.click('今日の20問');await s.close();
  s=await setup({storage,now:()=>Date.parse('2026-10-03T15:00:00Z')});assert.match(s.text(),/始める/);await s.click('今日の20問');
  assert.equal(storage.size,4);assert.ok([...storage.keys()].some(k=>k.endsWith('2026-10-03')));assert.ok([...storage.keys()].some(k=>k.endsWith('2026-10-04')));await s.close();
});
test('daily home refreshes its label at JST midnight without fetching candidates',async()=>{
  let now=Date.parse('2026-10-03T14:59:59Z'),tick;
  const s=await setup({now:()=>now,browser:{setTimeout:cb=>{tick=cb;return 1},clearTimeout:()=>{}}});
  await s.click('今日の20問');await s.click('← ホーム');assert.match(s.text(),/続きから/);
  now=Date.parse('2026-10-03T15:00:00Z');await act(async()=>tick());assert.match(s.text(),/始める/);
  assert.equal(s.calls.filter(x=>x==='daily-load').length,1);await s.close();
});
test('daily unlimited small-bank sets reuse safely with different attempt IDs',async()=>{
  const s=await setup({dailyQuestions:[q('q1')]});
  for(let set=0;set<5;set++){
    await s.click('今日の20問');assert.match(s.text(),/1 \/ 1問/);
    await s.clickChoice('a');await s.click('次の問題 →');assert.match(s.text(),/完了：1 \/ 1問/);
    await s.click('ホームに戻る');assert.match(s.text(),/次の20問/);
  }
  const saves=s.calls.filter(Array.isArray);assert.equal(saves.length,5);assert.equal(new Set(saves.map(c=>c[5])).size,5);
  assert.equal(s.calls.filter(c=>c==='daily-load').length,5);
  assert.equal(s.storage.size,2); // current set + daily ID history, not unlimited per-set documents
  await s.close();
});
test('daily second-set double start, failed save and reload preserve set identity',async()=>{
  const storage=new Map();let s=await setup({storage,dailyQuestions:[q('q1')]});
  await s.click('今日の20問');await s.clickChoice('a');await s.click('次の問題 →');
  const first=readDailySession(storage);await s.click('ホームに戻る');
  const start=s.renderer.root.findAllByType('button').find(b=>String(b.children).includes('今日の20問')).props.onClick;
  await act(async()=>Promise.all([start(),start()]));
  const second=readDailySession(storage);assert.notEqual(first.token,second.token);assert.equal(s.calls.filter(c=>c==='daily-load').length,2);
  await s.clickChoice('b');s.fail(true);await s.click('次の問題 →');
  const failed=s.calls.filter(Array.isArray).at(-1);assert.equal(readDailySession(storage).done.length,0);await s.close();
  s=await setup({storage,dailyQuestions:[q('q1')]});assert.match(s.text(),/続きから/);await s.click('今日の20問');
  assert.equal(readDailySession(storage).token,second.token);await s.clickChoice('b');await s.click('次の問題 →');
  assert.equal(s.calls.filter(Array.isArray)[0][5],failed[5]);assert.match(s.text(),/完了：1 \/ 1問/);await s.close();
});
test('daily active set crossing midnight saves to its original date then starts a fresh day',async()=>{
  let now=Date.parse('2026-10-03T14:59:59Z');const storage=new Map();
  const s=await setup({storage,now:()=>now,dailyQuestions:[q('q1'),q('q2')]});await s.click('今日の20問');
  const original=readDailySession(storage);await s.clickChoice('a');now=Date.parse('2026-10-03T15:00:00Z');
  await s.click('保存して終了');
  assert.equal(readDailySession(storage).date,'2026-10-03');assert.match(s.calls.filter(Array.isArray)[0][5],/daily-2026-10-03-/);
  await s.click('ホームに戻る');assert.match(s.text(),/始める/);await s.click('今日の20問');
  const today=readDailySession(storage);assert.equal(today.date,'2026-10-04');assert.notEqual(today.token,original.token);
  const yesterday=JSON.parse([...storage.entries()].find(([k])=>k.endsWith('2026-10-03'))[1]);assert.equal(yesterday.done.length,1);await s.close();
});
test('daily home contains one daily entry and no old ten-question or assessment menu',async()=>{
  const s=await setup();const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  assert.equal(s.renderer.root.findAllByType('button').filter(b=>text(b).includes('今日の20問')).length,1);
  assert.ok(!s.text().includes('今日の10問'));assert.ok(!s.text().includes('能力認定'));assert.ok(!s.text().includes('評価メニュー'));
  await s.close();
});
test('daily stale rating from earlier set cannot answer reused question in new set',async()=>{
  const s=await setup({dailyQuestions:[q('q1')]});await s.click('今日の20問');await s.clickChoice('a');
  const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  const oldRating=s.renderer.root.findAllByType('button').find(b=>text(b).includes('次の問題 →')).props.onClick;
  await act(async()=>oldRating());await s.click('ホームに戻る');await s.click('今日の20問');
  await act(async()=>oldRating());assert.equal(s.calls.filter(Array.isArray).length,1);assert.equal(readDailySession(s.storage).done.length,0);
  await s.clickChoice('b');await s.click('次の問題 →');assert.equal(s.calls.filter(Array.isArray).length,2);assert.match(s.text(),/正解 0/);await s.close();
});
test('daily home keeps brief description and collapsed resumption details',async()=>{
  const s=await setup();const details=s.renderer.root.findByType('details');
  assert.ok(!details.props.open);
  assert.equal(details.findByType('summary').children.join(''),'再開について');
  assert.match(s.text(),/未回答・復習・最近間違えた問題から、分野の偏りを抑えて出題。1日何回でも。/);
  const text=n=>typeof n==='string'?n:(n?.children??[]).map(text).join('');
  assert.match(text(details),/端末間同期なし/);assert.match(text(details),/日本時間/);assert.ok(!s.text().includes('苦手'));
  await s.close();
});
test('daily completed summary starts next set directly and guards double click',async()=>{
  const s=await setup({dailyQuestions:[q('q1')]});await s.click('今日の20問');await s.clickChoice('a');await s.click('次の問題 →');
  const first=readDailySession(s.storage);assert.match(s.text(),/ホームに戻る/);
  const next=s.renderer.root.findAllByType('button').find(b=>b.children.join('')==='次の20問').props.onClick;
  await act(async()=>Promise.all([next(),next()]));
  assert.notEqual(readDailySession(s.storage).token,first.token);assert.match(s.text(),/1 \/ 1問/);
  assert.equal(s.calls.filter(c=>c==='daily-load').length,2);assert.equal(s.calls.filter(Array.isArray).length,1);await s.close();
});
test('daily partial summary resumes same set directly without another candidate load',async()=>{
  const s=await setup();await s.click('今日の20問');await s.clickChoice('a');await s.click('保存して終了');
  const partial=readDailySession(s.storage);assert.match(s.text(),/途中保存：1 \/ 2問/);assert.match(s.text(),/ホームに戻る/);
  await s.click('続きから');assert.match(s.text(),/2 \/ 2問/);assert.equal(readDailySession(s.storage).token,partial.token);
  assert.equal(s.calls.filter(c=>c==='daily-load').length,1);await s.close();
});
test("review follows queue and finishes without random questions", async () => {
  const s = await setup();
  await s.click("復習モード");
  await s.click("復習を開始");
  assert.match(s.text(), /問題 q1/);
  await s.click("選択肢A");
  await s.click("次の問題 →");
  assert.match(s.text(), /問題 q2/);
  await s.click("選択肢A");
  await s.click("次の問題 →");
  assert.match(s.text(), /お疲れさまでした/);
  assert.equal(s.calls.includes("random"), false);
  assert.deepEqual(
    s.calls.map((c) => c[1]),
    ["q1", "q2"],
  );
  await s.close();
});
test("finish saves last answer immediately with the automatic rating before summary", async () => {
  const s = await setup();
  await s.click("クイズ");
  await s.click("選択肢A");
  await s.click("保存して終了");
  assert.equal(s.calls.filter(Array.isArray).length, 1);
  assert.match(s.text(), /お疲れさまでした/);
  await s.close();
});

test('stars toggle before and after answering without writing attempts or changing the answer', async () => {
  const s = await setup({ question: q('q1') });
  await s.click('クイズ');
  await s.click('☆ チェック');
  assert.equal(s.starCalls.length, 1);
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  assert.match(s.text(), /チェック済み/);
  await s.clickChoice('b');
  await s.click('★ チェック済み');
  assert.match(s.text(), /不正解/);
  assert.equal(s.starCalls[1].starred, false);
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  await s.click('☆ チェック');
  await s.click('保存して終了');
  assert.equal(s.calls.filter(Array.isArray)[0][4], 'again');
  await s.click('ホームに戻る');
  await s.click('★を振り返る');
  assert.match(s.text(), /問題 q1/);
  assert.match(s.text(), /正答：A/);
  assert.match(s.text(), /解説/);
  assert.equal(s.calls.filter(Array.isArray).length, 1);
  await s.click('★ チェック済み');
  assert.match(s.text(), /まだありません/);
  await s.close();
});

test('each study mode has one star in the question card and explanation beside the result', async () => {
  for (const mode of ['クイズ', '今日の20問', '復習モード', '試験モード']) {
    const s = await setup(); await s.click(mode);
    if (mode === '復習モード') await s.click('復習を開始');
    if (mode === '試験モード') await s.click('2025年度');
    const stars = () => s.renderer.root.findAllByType('button').filter(b => /^★を(付ける|外す)$/.test(b.props['aria-label'] ?? ''));
    assert.equal(stars().length, 1, mode + ' before');
    const header = s.renderer.root.findByProps({'aria-label':'問題情報とチェック'});
    assert.equal(header.findAllByType('button').length, 1);
    await s.click('☆ チェック');
    await s.clickChoice('a');
    assert.equal(stars().length, 1, mode + ' after');
    assert.match(s.text(), /A\.✓ 選択・正答/);
    const dock = s.renderer.root.findByProps({'aria-label':'回答結果と次の操作'});
    assert.equal(dock.findAllByType('button').filter(b => /^★を/.test(b.props['aria-label'] ?? '')).length, 0);
    const explanation = s.button('解説を見る');
    assert.equal(explanation.parent.findAllByProps({role:'status'}).length, 1);
    assert.equal(explanation.props.style.width, undefined);
    await s.click('★ チェック済み');
    assert.equal(s.starCalls.length, 2);
    assert.equal(s.calls.filter(Array.isArray).length, 0);
    await s.close();
  }
});

test('stars persist across reloads and are separate for each account', async () => {
  const store = new Map([['alice', new Set(['q2'])]]);
  let s = await setup({ uid: 'alice', starStore: store });
  await s.click('★を振り返る'); assert.match(s.text(), /問題 q2/); assert.doesNotMatch(s.text(), /問題 q1/); await s.close();
  s = await setup({ uid: 'bob', starStore: store });
  await s.click('★を振り返る'); assert.match(s.text(), /まだありません/); await s.close();
});

test('starred-only quiz follows a fixed queue, ignores filters, and finishes without random questions', async () => {
  const s = await setup({ starStore: new Map([['test', new Set(['q2', 'q1', 'missing'])]]) });
  await s.click('★を振り返る'); await s.click('★の問題だけ解く');
  assert.match(s.text(), /問題 q1/);
  await s.clickChoice('a'); await s.click('次の問題 →');
  assert.match(s.text(), /問題 q2/);
  await s.clickChoice('b'); await s.click('次の問題 →');
  assert.match(s.text(), /お疲れさまでした/);
  assert.equal(s.calls.includes('random'), false);
  assert.deepEqual(s.calls.filter(Array.isArray).map(c => c[4]), ['good', 'again']);
  await s.close();
});

test('exam stars are available before and after answering without changing exam grading', async () => {
  const s = await setup();
  await s.click('試験モード'); await s.click('2025年度');
  await s.click('☆ チェック'); await s.clickChoice('a');
  await s.click('★ チェック済み'); await s.click('☆ チェック');
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  await s.click('結果を見る'); await s.click('B問題へ進む');
  await s.clickChoice('b'); await s.click('結果を見る');
  assert.equal(s.calls.find(c => c[0] === 'exam')[1].score, 50);
  assert.equal(s.starCalls.length, 3);
  await s.close();
});

test('failed star writes never show false success and do not block answer saving', async () => {
  let fail = true;
  const s = await setup({ starSave: async () => { if (fail) throw Error('offline'); } });
  await s.click('クイズ'); await s.click('☆ チェック');
  assert.match(s.text(), /★の保存に失敗/); assert.doesNotMatch(s.text(), /チェック済み/);
  fail = false; await s.click('★を再読み込み'); await s.click('☆ チェック');
  assert.match(s.text(), /チェック済み/);
  await s.clickChoice('a'); await s.click('次の問題 →');
  assert.equal(s.calls.filter(Array.isArray).length, 1); await s.close();
});

test('star load failure and question-list failure are not reported as an empty list', async () => {
  let fail = true;
  const s = await setup({ starLoad: async () => { if (fail) throw Error('offline'); return ['q1']; } });
  await s.click('★を振り返る'); assert.match(s.text(), /★を読み込めません/); assert.doesNotMatch(s.text(), /まだありません/);
  fail = false; await s.click('★を再読み込み'); assert.match(s.text(), /問題 q1/); await s.close();
  const t = await setup({ starQuestionsLoad: async () => { throw Error('offline'); } });
  await t.click('★を振り返る'); assert.match(t.text(), /問題を読み込めません/); assert.doesNotMatch(t.text(), /まだありません/); await t.close();
});

test('pending star write and captured old handler cannot write into the next account', async () => {
  const authRef = {}; let release;
  const s = await setup({ uid: 'alice', authRef, starSave: () => new Promise(resolve => { release = resolve; }) });
  await s.click('クイズ'); const old = s.button('☆ チェック').props.onClick;
  let pending; await act(async () => { pending = old(); });
  await act(async () => authRef.change({ uid: 'bob' }));
  await act(async () => { release(); await pending; });
  await act(async () => old());
  assert.equal(s.starCalls.length, 1); assert.equal(s.starCalls[0].uid, 'alice');
  await s.click('★を振り返る'); assert.match(s.text(), /まだありません/); await s.close();
});

test('late old star load cannot replace the current account list after A-B-A', async () => {
  const authRef = {}; let release; let calls = 0;
  const s = await setup({ uid: 'alice', authRef, starLoad: uid => uid === 'alice' && ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(uid === 'alice' ? ['q2'] : []) });
  await act(async () => authRef.change({ uid: 'bob' }));
  await act(async () => authRef.change({ uid: 'alice' }));
  await act(async () => release(['q1']));
  await s.click('★を振り返る'); assert.match(s.text(), /問題 q2/); assert.doesNotMatch(s.text(), /問題 q1/); await s.close();
});

test('star save double clicks are locked and a question change does not apply the star to the next question', async () => {
  let release;
  const s = await setup({ starSave: () => new Promise(resolve => { release = resolve; }) });
  await s.click('復習モード'); await s.click('復習を開始');
  const toggle = s.button('☆ チェック').props.onClick;
  await act(async () => { toggle(); toggle(); });
  assert.equal(s.starCalls.length, 1);
  await s.clickChoice('a'); await s.click('次の問題 →'); assert.match(s.text(), /問題 q2/);
  await act(async () => release());
  assert.doesNotMatch(s.text(), /チェック済み/); assert.equal(s.starCalls[0].id, 'q1'); await s.close();
});

test('automatic SRS schedules wrong answers earlier than correct answers, including mature cards', () => {
  const { scheduleCard, automaticRating } = load('src/lib/srs.ts', {});
  const now = new Date('2026-10-25T00:00:00Z');
  for (const card of [null, { stability: 30, difficulty: 5, elapsedDays: 30, scheduledDays: 30, reps: 10, lapses: 0, state: 2, lastReview: new Date('2026-09-25T00:00:00Z'), due: now }]) {
    const wrong = scheduleCard(card, automaticRating(false), now);
    const correct = scheduleCard(card, automaticRating(true), now);
    assert.ok(wrong.nextDue < correct.nextDue);
  }
});

test('captured continue from a previous review question cannot save a new attempt ID', async () => {
  const s = await setup();
  await s.click('復習モード'); await s.click('復習を開始'); await s.clickChoice('a');
  const old = s.button('次の問題 →').props.onClick;
  await act(async () => old());
  await s.clickChoice('b');
  await act(async () => old());
  assert.equal(s.calls.filter(Array.isArray).length, 1);
  await s.click('次の問題 →');
  assert.deepEqual(s.calls.filter(Array.isArray).map(c => c[1]), ['q1','q2']); await s.close();
});

test('star repository writes only the owner preference and preserves all existing study records', async () => {
  const writes = []; const user = { currentUser: { uid: 'alice' } };
  const { getQuestionStars, setQuestionStar } = load('src/lib/questionStars.ts', {
    './firebase': { auth: user, db: {} },
    'firebase/firestore': {
      doc: (...args) => args.filter(x => typeof x === 'string').join('/'),
      collection: (...args) => args.filter(x => typeof x === 'string').join('/'),
      serverTimestamp: () => 'server-time',
      getDocs: async () => ({ docs: [{id:'q1',data:()=>({starred:true})},{id:'q2',data:()=>({starred:false})}] }),
      setDoc: async (...args) => writes.push(args),
    },
  });
  assert.deepEqual(Array.from(await getQuestionStars('alice')), ['q1']);
  await setQuestionStar('alice', 'q1', true); await setQuestionStar('alice', 'q1', false);
  assert.equal(writes.length, 2);
  assert.equal(writes[0][0], 'users/alice/questionStars/q1');
  assert.deepEqual(Object.keys(writes[0][1]).sort(), ['questionId','starred','updatedAt']);
  assert.equal(writes[1][1].starred, false);
  await assert.rejects(setQuestionStar('bob', 'q1', true));
  await assert.rejects(setQuestionStar('alice', 'bad/id', true));
  assert.equal(writes.length, 2);
});
test("failed saving stays on same review question and retries with same attempt ID", async () => {
  const s = await setup();
  await s.click("復習モード");
  await s.click("復習を開始");
  await s.click("選択肢A");
  s.fail(true);
  await s.click("次の問題 →");
  assert.match(s.text(), /失敗しました/);
  assert.match(s.text(), /問題 q1/);
  s.fail(false);
  await s.click("次の問題 →");
  const saves = s.calls.filter(Array.isArray);
  assert.equal(saves[0][5], saves[1][5]);
  assert.match(s.text(), /問題 q2/);
  await s.close();
});
test("attempt retry only updates SRS once and failed transaction saves nothing", async () => {
  const store = new Map();
  let fail = false;
  const timestamp = (d) => ({ toDate: () => d });
  const api = {
    doc: (...args) => args.filter((x) => typeof x === "string").join("/"),
    collection: (...args) =>
      args.filter((x) => typeof x === "string").join("/"),
    Timestamp: { fromDate: timestamp },
    runTransaction: async (_, fn) => {
      const staged = [];
      const res = await fn({
        get: async (path) => ({
          exists: () => store.has(path),
          data: () => store.get(path),
        }),
        set: (path, data) => staged.push([path, data]),
      });
      if (fail) throw Error("offline");
      for (const [p, d] of staged) store.set(p, d);
      return res;
    },
  };
  let schedules = 0;
  const { saveAttempt } = load("src/lib/firebaseHelpers.ts", {
    "firebase/firestore": api,
    "firebase/auth": {},
    "firebase/functions": {},
    "./firebase": { db: {} },
    "./srs": {
      scheduleCard: () => {
        schedules++;
        return { nextCard: {}, nextDue: new Date() };
      },
    },
  });
  fail = true;
  await assert.rejects(saveAttempt("u", "q1", "a", "a", "good", "a1"));
  assert.equal(store.size, 0);
  fail = false;
  await saveAttempt("u", "q1", "a", "a", "good", "a1");
  const before = schedules;
  await saveAttempt("u", "q1", "a", "a", "good", "a1");
  assert.equal(schedules, before);
  assert.equal(store.size, 2);
});
test("Functions reject forged admins and preserve muro as sole administrator", async () => {
  let created = 0;
  const admin = {
    initializeApp() {},
    firestore: () => ({
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: true, data: () => ({ role: "admin" }) }),
          set: async () => {},
        }),
      }),
    }),
    auth: () => ({
      createUser: async () => {
        created++;
        return { uid: "new" };
      },
      updateUser: async () => {},
    }),
  };
  class HttpsError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  const functions = load("functions/index.js", {
    "firebase-admin": admin,
    "firebase-functions/v2/https": { onCall: (fn) => fn, HttpsError },
  });
  await assert.rejects(
    functions.adminCreateUser({
      auth: { uid: "member" },
      data: { username: "someone", password: "test123", role: "user" },
    }),
    (e) => e.code === "permission-denied",
  );
  await assert.rejects(
    functions.changeUserPassword({
      auth: { uid: "member" },
      data: { targetUid: "other", newPassword: "test123" },
    }),
    (e) => e.code === "permission-denied",
  );
  await assert.rejects(
    functions.adminCreateUser({
      auth: { uid: "kuredXmbTWhCfx4dVtvdUyiZsUq1" },
      data: { username: "someone", password: "test123", role: "admin" },
    }),
    (e) => e.code === "invalid-argument",
  );
  assert.equal(created, 0);
  assert.equal(
    (
      await functions.adminCreateUser({
        auth: { uid: "kuredXmbTWhCfx4dVtvdUyiZsUq1" },
        data: { username: "someone", password: "test123", role: "user" },
      })
    ).success,
    true,
  );
});
test("home after answering saves with automatic rating rather than dropping the answer", async () => {
  const s = await setup();
  await s.click("クイズ");
  await s.click("選択肢A");
  await s.click("← ホーム");
  assert.equal(s.calls.filter(Array.isArray).length, 1);
  assert.match(s.text(), /お疲れさまでした/);
  await s.close();
});
test("screen markup matches original unaffected screens and reviewed answer panel baseline", async () => {
  const hashes = {};
  const crypto = require("node:crypto");
  const snap = (s, name) => {
    // The requested exam-only explanation button is covered by interaction tests.
    // Remove only that new node when comparing the otherwise unchanged old dock.
    const tree = s.renderer.toJSON();
    if (name === "exam-answered") {
      const strip = node => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(strip);
        if (node.children) { node.children = node.children.filter(child => !(child?.type === 'button' && child.children?.join('') === '解説を見る')); node.children.forEach(strip); }
      };
      strip(tree);
    }
    hashes[name] = crypto
      .createHash("sha256")
      .update(JSON.stringify(tree))
      .digest("hex");
  };
  let s = await setup();
  snap(s, "home");
  await s.click("設定");
  snap(s, "settings");
  await s.click("2025a");
  await s.click("気道管理");
  snap(s, "filters");
  await s.click("← ホーム");
  await s.click("成績確認");
  snap(s, "stats");
  await s.click("← ホーム");
  await s.click("復習モード");
  snap(s, "review-list");
  await s.click("復習を開始");
  snap(s, "review-question");
  await s.click("選択肢A");
  snap(s, "answered");
  await s.click("解説を見る");
  snap(s, "explanation");
  await s.click("×");
  snap(s, "finish-prompt");
  await s.click("保存して終了");
  snap(s, "summary");
  await s.click("ホームに戻る");
  await s.click("試験モード");
  snap(s, "exam-select");
  await s.click("2025年度");
  snap(s, "exam-question");
  await s.click("← ホーム");
  snap(s, "exam-warning");
  await s.click("続ける");
  await s.click("選択肢A");
  snap(s, "exam-answered");
  await s.click("結果を見る");
  snap(s, "exam-transition");
  await s.click("B問題へ進む");
  snap(s, "exam-b");
  await s.click("選択肢B");
  await s.click("結果を見る");
  snap(s, "exam-result");
  assert.equal(s.calls.find((c) => c[0] === "exam")[1].score, 50);
  await s.click("履歴を見る");
  snap(s, "exam-history");
  await s.close();
  s = await setup({ admin: true });
  snap(s, "admin-home");
  await s.click("管理者パネル");
  snap(s, "admin-panel");
  await s.click("PW変更");
  snap(s, "password-panel");
  await s.close();
  s = await setup({ empty: true });
  await s.click("クイズ");
  snap(s, "empty");
  await s.close();
  s = await setup({ multi: true });
  await s.click("クイズ");
  await s.click("選択肢A");
  snap(s, "multi-selected");
  await s.click("選択肢B");
  snap(s, "multi-answered");
  await s.close();
  // Preserve the original refactor baseline for screens outside this UI change.
  const changed = [
    "review-question",
    "answered",
    "explanation",
    "finish-prompt",
    "exam-question",
    "exam-warning",
    "exam-answered",
    "exam-b",
    "multi-selected",
    "multi-answered",
  ];
  if (process.env.RECORD_ANSWER_PANEL_BASELINE === "1") {
    fs.writeFileSync(
      "tests/answer-panel-baseline.json",
      JSON.stringify(
        Object.fromEntries(changed.map((name) => [name, hashes[name]])),
        null,
        2,
      ) + "\n",
    );
  }
  const updated = JSON.parse(
    fs.readFileSync("tests/answer-panel-baseline.json"),
  );
  assert.deepEqual(Object.keys(updated).sort(), [...changed].sort());
  // User-requested learning/annual-count screens and overlays with the changed
  // home beneath them are replaced. Admin/password components are unchanged.
  // Preserve both previous baselines for every other state.
  const learningChanged = ["home", "admin-home", "admin-panel", "password-panel", "stats", "exam-select"];
  if (process.env.RECORD_LEARNING_BASELINE === "1") {
    fs.writeFileSync("tests/learning-screen-baseline.json", JSON.stringify(
      Object.fromEntries(learningChanged.map(name => [name, hashes[name]])), null, 2) + "\n");
  }
  const learningUpdated = JSON.parse(fs.readFileSync("tests/learning-screen-baseline.json"));
  assert.deepEqual(Object.keys(learningUpdated).sort(), [...learningChanged].sort());
  // 2026-10-25: explicitly reviewed automatic-answer/star changes only.
  // Keep all three historical baselines intact; unchanged states still use them.
  const starsChanged = [...changed, 'home', 'admin-home', 'admin-panel', 'password-panel'];
  if (process.env.RECORD_STARS_BASELINE === '1') fs.writeFileSync('tests/stars-screen-baseline.json', JSON.stringify(Object.fromEntries(starsChanged.map(name => [name, hashes[name]])), null, 2) + '\n');
  const starsUpdated = JSON.parse(fs.readFileSync('tests/stars-screen-baseline.json'));
  assert.deepEqual(Object.keys(starsUpdated).sort(), [...starsChanged].sort());
  // 2026 X3 support: visually reviewed selection text and aria-pressed states.
  // Preserve all historical baselines; replace only the two multi-choice states.
  const multiUpdated = JSON.parse(fs.readFileSync('tests/multi-selection-baseline.json'));
  assert.deepEqual(Object.keys(multiUpdated).sort(), ['multi-answered', 'multi-selected']);
  assert.deepEqual(hashes, {
    ...JSON.parse(fs.readFileSync("tests/screen-baseline.json")),
    ...updated,
    ...learningUpdated,
    ...starsUpdated,
    ...multiUpdated,
  });
});

test("correctness automatically chooses the rating, with no four recall buttons", async () => {
  for (const [choice, rating] of [
    ['選択肢B', 'again'],
    ['選択肢A', 'good'],
  ]) {
    const s = await setup();
    await s.click("復習モード");
    await s.click("復習を開始");
    assert.equal(
      s.renderer.root.findAllByProps({ "aria-label": "回答結果と次の操作" })
        .length,
      0,
    );
    await s.click(choice);
    assert.doesNotMatch(s.text(), /思い出せない|迷った|思い出せた|余裕で分かった/);
    assert.match(s.text(), /正答：A/);
    const dock = s.renderer.root.findByProps({
      "aria-label": "回答結果と次の操作",
    });
    assert.equal(dock.props.style.flexShrink, 0);
    const scroll = s.renderer.root.findByProps({
      "aria-label": "問題と選択肢",
    });
    assert.equal(scroll.props.style.overflowY, "auto");
    assert.equal(
      scroll.findAllByProps({ "aria-label": "回答結果と次の操作" }).length,
      0,
    );
    await s.click('次の問題 →');
    assert.equal(s.calls.filter(Array.isArray)[0][4], rating);
    assert.match(s.text(), /問題 q2/);
    await s.close();
  }
});

test("opening and closing explanation never saves an answer; next saves automatically", async () => {
  const s = await setup();
  await s.click("復習モード");
  await s.click("復習を開始");
  await s.click("選択肢A");
  await s.click("解説を見る");
  assert.equal(s.renderer.root.findAllByProps({ role: "dialog" }).length, 1);
  const dialog = s.renderer.root.findByProps({ role: "dialog" });
  assert.equal(dialog.findByProps({ tabIndex: 0 }).props.style.overflowY, "auto");
  await s.click("×");
  assert.equal(s.calls.filter(Array.isArray).length, 0);
  await s.click("次の問題 →");
  assert.match(s.text(), /問題 q2/);
  assert.equal(s.calls.filter(Array.isArray).length, 1);
  await s.close();
});

test("exam explanation is available only after answering and never changes grading or saves", async () => {
  const s = await setup();
  await s.click("試験モード"); await s.click("2025年度");
  assert.equal(s.renderer.root.findAllByType('button').filter(b=>b.children.join('')==='解説を見る').length,0);
  await s.click("選択肢A");
  const before = JSON.stringify(s.calls);
  await s.click("解説を見る");
  assert.equal(s.renderer.root.findAllByProps({role:'dialog'}).length,1);
  assert.match(s.text(),/解説/);
  await s.click("×");
  assert.equal(s.renderer.root.findAllByProps({role:'dialog'}).length,0);
  assert.equal(JSON.stringify(s.calls),before);
  await s.click("解説を見る"); await s.click("×"); await s.click("結果を見る");
  await s.click("B問題へ進む");
  assert.equal(s.renderer.root.findAllByProps({role:'dialog'}).length,0);
  await s.click("選択肢B"); await s.click("解説を見る"); await s.click("×"); await s.click("結果を見る");
  assert.equal(s.calls.find(c=>Array.isArray(c)&&c[0]==='exam')[1].score,50);
  await s.close();
});

test("scanned question preserves line breaks, figure, combination answer and explanation without saving on reveal", async () => {
  const question={...q('scan1'),id:'2015a-44',year:'2015a',qnum:44,
    stem:'テスト専用設問\n（1）第一の記述\n（2）第二の記述',
    choices:{a:'（1）、（2）',b:'（1）、（3）',c:'（2）、（3）',d:'（2）、（3）、（4）',e:'（3）、（4）、（5）'},
    answer:'d',category:'CE関連',is_image_question:true,main_image:'q44-test.png',
    explanation:'独自解説のテスト\n出題当時と現在の違い'};
  const s=await setup({question,years:['2015a','2015b']});
  await s.click('クイズ');
  assert.match(s.text(),/2015a Q44/);
  assert.ok(s.renderer.root.findAllByType('span').some(n=>n.props.style?.whiteSpace==='pre-wrap' && n.children.includes(question.stem)));
  assert.equal(s.renderer.root.findByType('img').props.src,'/quiz-images/2015a/q44-test.png');
  await s.click('（2）、（3）、（4）');
  assert.match(s.text(),/✓ 正解/);
  await s.click('解説を見る');
  assert.match(s.text(),/出題当時と現在の違い/);
  assert.equal(s.calls.filter(Array.isArray).length,0);
  await s.click('×');
  await s.click('次の問題 →');
  const saved=s.calls.filter(Array.isArray)[0];
  assert.equal(saved[1],'2015a-44');assert.equal(saved[2],'d');
  await s.close();
});

test('historical exam preserves skipped numbers and scores only the available questions',async()=>{
 const old=(part,n)=>({...q('q'+n),id:`2015${part}-${n}`,year:`2015${part}`,qnum:n});
 const s=await setup({years:['2015a','2015b'],examQuestions:{'2015a':[old('a',35),old('a',42)],'2015b':[old('b',60)]}});
 await s.click('試験モード');
 assert.match(s.text(),/原本の欠番・確認待ちの問題を除いて/);
 assert.match(s.text(),/A問題 54問・B問題 60問/);
 await s.click('2015年度');
 assert.match(s.text(),/Q35/);
 await s.click('選択肢A');await s.click('次の問題');
 assert.match(s.text(),/Q42/);
 await s.click('選択肢B');await s.click('結果を見る');await s.click('B問題へ進む');
 assert.match(s.text(),/Q60/);
 await s.click('選択肢A');await s.click('結果を見る');
 const result=s.calls.find(c=>Array.isArray(c)&&c[0]==='exam')[1];
 assert.equal(result.totalQuestions,3);assert.equal(result.correctAnswers,2);assert.equal(result.score,67);
 assert.deepEqual(Array.from(result.answers,a=>a.questionId),['2015a-35','2015a-42','2015b-60']);
 await s.close();
});

test('every approved scanned question completes display, correct response, explanation and mock save', {skip:!process.env.SCAN_REVIEW_BUNDLE},async()=>{
 const bundle=JSON.parse(fs.readFileSync(process.env.SCAN_REVIEW_BUNDLE));
 const {validateScanImport}=await import('../scripts/scan-import-validation.mjs');
 const questions=validateScanImport(bundle);
 for(const row of questions){
  const s=await setup({question:{id:row.id,...row.data},years:[row.data.year]});
  try{
   await s.click('クイズ');
   assert.ok(s.text().includes(row.data.stem),row.id+' stem');
   if(row.data.is_image_question){
    assert.equal(s.renderer.root.findByType('img').props.src,`/quiz-images/${row.data.year}/${row.data.main_image}`,row.id+' figure');
   }
   for(const choice of row.data.answer)await s.clickChoice(choice);
   assert.match(s.text(),/✓ 正解/,row.id);
   await s.click('解説を見る');
   assert.ok(s.text().includes(row.data.explanation),row.id+' explanation');
   assert.equal(s.calls.filter(Array.isArray).length,0);
   await s.click('×');await s.click('次の問題 →');
   const saved=s.calls.filter(Array.isArray);
   assert.equal(saved.length,1,row.id+' save count');
   assert.equal(saved[0][1],row.id);assert.equal(saved[0][2],row.data.answer);
  } finally {await s.close();}
 }
});


const x3Question = (part='a',num=59) => ({...q('q'+num),id:`2026${part}-${num}`,year:`2026${part}`,qnum:num,
 stem:'【合成データ】3つ選べ。',choices:{a:'項目A',b:'項目B',c:'項目C',d:'項目D',e:'項目E'},answer:part==='a'?'bcd':'abc'});
test('X3 waits for three choices, supports deselection and grades order-independently before saving once',async()=>{
 const question=x3Question();const s=await setup({question});
 await s.click('クイズ');assert.match(s.text(),/3つ選んでください（0\/3）/);
 await s.clickChoice('d');await s.clickChoice('b');
 assert.match(s.text(),/3つ選んでください（2\/3）/);assert.ok(!s.button('次の問題 →'));
 assert.equal(s.renderer.root.findAllByProps({'aria-pressed':true}).length,2);
 assert.match(s.text(),/✓ 選択中/);
 await s.clickChoice('b');assert.match(s.text(),/（1\/3）/);
 await s.clickChoice('c');assert.match(s.text(),/（2\/3）/);
 await s.clickChoice('b');assert.match(s.text(),/✓ 正解/);
 await s.click('解説を見る');assert.equal(s.calls.filter(Array.isArray).length,0);
 await s.click('×');await s.click('保存して終了');
 const saves=s.calls.filter(Array.isArray);assert.equal(saves.length,1);assert.equal(saves[0][1],question.id);
 assert.equal(saves[0][2],'dcb');assert.equal(saves[0][3],'bcd');assert.equal(saves[0][4],'good');
 await s.close();
});
test('X3 incorrect combination remains unanswered after two and records an automatic Again after three',async()=>{
 const s=await setup({question:x3Question()});await s.click('クイズ');
 await s.clickChoice('a');await s.clickChoice('c');assert.ok(!s.button('次の問題 →'));
 await s.clickChoice('d');assert.match(s.text(),/✗ 不正解/);assert.match(s.text(),/B・C・D/);
 assert.match(s.text(), /A\.× 選択項目A/);
 assert.match(s.text(), /B\.正答項目B/);
 assert.match(s.text(), /C\.✓ 選択・正答項目C/);
 assert.match(s.text(), /E\.項目E/);
 await s.click('保存して終了');assert.equal(s.calls.filter(Array.isArray)[0][4],'again');await s.close();
});
test('daily and starred X3 questions keep all three selected keys through their existing save path',async()=>{
 for(const mode of ['daily','stars']){
  const question=x3Question();const s=await setup({dailyQuestions:[question],starQuestions:[question],starStore:new Map([['test',[question.id]]])});
  if(mode==='daily')await s.click('今日の20問');
  else {await s.click('★を振り返る');await s.click('★の問題だけ解く');}
  await s.clickChoice('b');await s.clickChoice('c');assert.match(s.text(),/（2\/3）/);
  await s.clickChoice('d');assert.match(s.text(),/✓ 正解/);await s.click('保存して終了');
  const saves=s.calls.filter(Array.isArray);assert.equal(saves.length,1);assert.equal(saves[0][2],'bcd');await s.close();
 }
});
test('exam X3 in both A and B waits for three and preserves all-or-nothing grading and selected keys',async()=>{
 const a=x3Question(),b=x3Question('b',57);
 const s=await setup({years:['2026a','2026b'],examQuestions:{'2026a':[a],'2026b':[b]}});
 await s.click('試験モード');await s.click('2026年度');
 await s.clickChoice('d');await s.clickChoice('b');assert.match(s.text(),/（2\/3）/);assert.ok(!s.button('結果を見る'));
 await s.clickChoice('c');assert.match(s.text(),/✓ 正解/);await s.click('結果を見る');await s.click('B問題へ進む');
 assert.match(s.text(),/（0\/3）/);await s.clickChoice('a');await s.clickChoice('b');assert.ok(!s.button('結果を見る'));
 await s.clickChoice('e');assert.match(s.text(),/✗ 不正解/);
 assert.match(s.text(), /E\.× 選択項目E/);
 assert.match(s.text(), /C\.正答項目C/);
 await s.click('結果を見る');
 const result=s.calls.find(c=>Array.isArray(c)&&c[0]==='exam')[1];
 assert.equal(result.score,50);assert.equal(result.totalQuestions,2);assert.equal(result.correctAnswers,1);
 assert.deepEqual(Array.from(result.answers,a=>a.selected),['dbc','abe']);
 assert.equal(s.calls.filter(c=>Array.isArray(c)&&c[0]!=='exam').length,0);await s.close();
});


test('closely spaced X3 taps count each distinct option once and cannot grade the last tap twice',async()=>{
 for(const mode of ['quiz','exam']){
  const question=x3Question();const s=await setup({question,years:['2026a','2026b'],examQuestions:{'2026a':[question],'2026b':[x3Question('b',57)]}});
  if(mode==='quiz')await s.click('クイズ');else{await s.click('試験モード');await s.click('2026年度');}
  const handler=key=>s.renderer.root.findAllByType('button').find(b=>(b.children||[]).flatMap(n=>n?.children||[]).join('').startsWith(key.toUpperCase()+'.')).props.onClick;
  const b=handler('b'),c=handler('c'),d=handler('d');
  await act(async()=>{b();c();d();d();});assert.match(s.text(),/✓ 正解/);
  if(mode==='quiz'){await s.click('保存して終了');assert.equal(s.calls.filter(Array.isArray).length,1);}
  else{await s.click('結果を見る');await s.click('B問題へ進む');await s.clickChoice('a');await s.clickChoice('b');await s.clickChoice('c');await s.click('結果を見る');const result=s.calls.find(c=>Array.isArray(c)&&c[0]==='exam')[1];assert.equal(result.totalQuestions,2);assert.equal(result.score,100);}
  await s.close();
 }
});
