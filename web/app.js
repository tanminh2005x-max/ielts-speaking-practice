'use strict';

/* All question text and transcripts are rendered as text nodes, never as HTML. */
const $ = (id) => document.getElementById(id);
const state = {
  page: 'practice', mode: '1', config: null, questions: [], sequence: [],
  question: null, questionIndex: 0, chosenIds: new Set(), sessionId: '',
  phase: 'idle', prepDone: false, recording: null, audioBlob: null, audioUrl: null,
  answerSeconds: 0, timer: null, expiryTimer: null, deadline: 0, stats: null, history: [],
  requestNumber: 0, busy: false, lastAttempt: null, micTester: null, audioQuality: null,
  answerQuestion: null, answerSessionId: '', attemptRequestId: '', activeTopic: '',
  transcriptionSource: 'manual',
};

const labels = {fluency_coherence: 'Fluency & coherence', lexical_resource: 'Lexical resource',
  grammar: 'Grammar range & accuracy'};

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined && content !== null) element.textContent = String(content);
  return element;
}

function errorMessage(data) {
  if (typeof data?.detail === 'string') return data.detail;
  if (Array.isArray(data?.detail)) return data.detail.map((x) => x.msg).filter(Boolean).join('; ');
  return 'Something went wrong. Check your connection and try again.';
}

async function api(path, options = {}) {
  const {timeoutMs = 540000, ...requestOptions} = options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try { response = await fetch('/api' + path, {cache: 'no-store', ...requestOptions, signal: controller.signal}); }
    catch (_err) {
      throw new Error(controller.signal.aborted ? 'Analysis request timed out.' : 'Cannot connect to the local server.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(errorMessage(data));
    return data;
  } finally {clearTimeout(timeout);}
}

let toastTimeout;
function showToast(message, isError = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = 'toast' + (isError ? ' error' : '');
  toast.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {toast.hidden = true;}, 6000);
}

function secondsToClock(seconds) {
  const num = Math.max(0, Math.ceil(seconds));
  return String(Math.floor(num / 60)).padStart(2, '0') + ':' + String(num % 60).padStart(2, '0');
}

function shortDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString(undefined,
    {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
}

function newSessionId() {
  return (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() :
    String(Date.now()) + '-' + Math.floor(Math.random() * 100000);
}

function setPage(page) {
  if (['starting','processing','recording','preparing'].includes(state.phase) || state.micTester) {
    showToast('Finish the current recording or preparation first.', true);
    return;
  }
  state.page = page;
  for (const name of ['practice','history','insights']) {
    $(name + 'Page').hidden = name !== page;
    const button = document.querySelector(`.nav-item[data-page="${name}"]`);
    button.classList.toggle('active', name === page);
    if (name === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('breadcrumbCurrent').textContent = ({practice:'Practice studio', history:'Practice history', insights:'My progress'})[page];
  if (page === 'history') void loadHistory();
  if (page === 'insights') void loadStats();
  window.scrollTo({top: 0, behavior: 'smooth'});
}

async function changeMode(mode) {
  if (['starting','recording','preparing','processing','review'].includes(state.phase) || state.micTester || state.busy) {
    showToast('Finish this response before switching modes.', true); return;
  }
  state.mode = mode;
  state.questionIndex = 0;
  state.sessionId = newSessionId();
  state.chosenIds = new Set();
  $('topicSelect').disabled = mode === 'mock';
  for (const button of document.querySelectorAll('.mode-card')) {
    const active = button.dataset.mode === mode;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-pressed', String(active));
  }
  const token = ++state.requestNumber;
  try {
    if (mode === 'mock') {
      const data = await api('/mock');
      if (token !== state.requestNumber) return;
      state.sequence = data.questions;
      state.questions = data.questions;
      fillTopics([]);
      showQuestion(state.sequence[0]);
    } else {
      const data = await api(`/questions?part=${mode}`);
      if (token !== state.requestNumber) return;
      state.questions = data.questions;
      state.sequence = [];
      fillTopics(data.topics);
      pickQuestion();
    }
  } catch (err) { showToast(err.message, true); }
}

function fillTopics(topics) {
  const select = $('topicSelect');
  select.replaceChildren(new Option('All topics', ''));
  for (const topic of topics) select.add(new Option(topic, topic));
  state.activeTopic = '';
}

function pickQuestion() {
  const topic = $('topicSelect').value;
  let choices = state.questions.filter((q) => !topic || q.topic === topic);
  if (!choices.length) {showToast('No questions for this topic.', true); return;}
  let unseen = choices.filter((q) => !state.chosenIds.has(q.id));
  if (!unseen.length) {state.chosenIds.clear(); unseen = choices;}
  const pick = unseen[Math.floor(Math.random() * unseen.length)];
  state.chosenIds.add(pick.id);
  showQuestion(pick);
}

function stopTimer() {
  if (state.timer) clearInterval(state.timer);
  if (state.expiryTimer) clearTimeout(state.expiryTimer);
  state.timer = null;
  state.expiryTimer = null;
}

function speakingSeconds(question) {
  const part = Number(question?.part);
  return part === 2 ? 120 : part === 1 ? 45 : 60;
}

function countdown(seconds, status, onExpire, startedAt = performance.now()) {
  stopTimer();
  state.deadline = startedAt + seconds * 1000;
  $('timerStatus').textContent = status;
  let expired = false;
  const expire = () => {
    if (expired) return;
    expired = true;
    stopTimer();
    $('clock').textContent = '00:00';
    onExpire();
  };
  const update = () => {
    const remaining = Math.max(0, (state.deadline - performance.now()) / 1000);
    $('clock').textContent = secondsToClock(remaining);
    if (remaining <= 0) expire();
  };
  update();
  if (!expired) {
    state.timer = setInterval(update, 180);
    // Recording completion must not depend on the visual timer being repainted.
    state.expiryTimer = setTimeout(expire, Math.max(0, state.deadline - performance.now()));
  }
}

function resetRecording() {
  stopTimer();
  if (state.audioUrl) {URL.revokeObjectURL(state.audioUrl); state.audioUrl = null;}
  state.audioBlob = null;
  state.audioQuality = null;
  state.recording = null;
  state.answerQuestion = null;
  state.answerSessionId = '';
  state.attemptRequestId = '';
  $('audioWarning').hidden = true;
  state.answerSeconds = 0;
  $('playback').hidden = true;
  $('playback').removeAttribute('src');
  $('transcriptInput').value = '';
  state.transcriptionSource = 'manual';
  $('transcriptInput').readOnly = false;
  $('transcribeButton').hidden = true;
  $('autoTranscriptConsent').checked = false;
  $('reviewPanel').hidden = true;
  $('resultPanel').hidden = true;
  state.lastAttempt = null;
  analysisStatus('');
  $('notesCard').hidden = true;
  $('prepNotes').value = '';
}

function showQuestion(question) {
  if (!question) return;
  resetRecording();
  state.question = question;
  state.phase = 'idle';
  state.prepDone = false;
  state.questionIndex += 1;
  $('questionPart').textContent = 'PART 0' + question.part;
  $('questionTitle').textContent = question.prompt;
  $('questionCount').textContent = question.topic.toUpperCase();
  if ($('questionSource')) $('questionSource').textContent = question.source_file ?
    `Q3 2026 forecast · PDF page ${question.source_page} · ${question.id}` : 'Earlier practice question';
  $('sessionCounter').textContent = state.mode === 'mock' ?
    `Mock · ${state.questionIndex} of ${state.sequence.length}` :
    `Part ${question.part} · Question ${state.questionIndex}`;
  $('questionTip').textContent = question.part === 2 ?
    'Start speaking for 2 minutes, or use the optional 1-minute preparation below.' :
    question.part === 3 ? 'Support your view with a reason, comparison or consequence.' :
      'Aim for a natural answer with a reason and a specific example.';
  const cues = $('questionCues');
  cues.replaceChildren();
  cues.hidden = !question.cues?.length;
  for (const item of question.cues || []) cues.append(node('li', '', item));
  $('notesCard').hidden = question.part !== 2;
  $('timerStatus').textContent = 'RESPONSE TIME';
  $('clock').textContent = secondsToClock(question.part === 2 ? 120 : question.part === 1 ? 45 : 60);
  $('timerSub').textContent = question.part === 2 ? '2 minutes of recording from the first click' : 'Press start when ready';
  $('recorderState').textContent = 'READY';
  $('recorderState').classList.remove('recording');
  document.querySelector('.timer-ring').classList.remove('counting', 'recording');
  $('recorderTitle').textContent = question.part === 2 ? 'Ready for your 2-minute answer?' : "You're up!";
  $('recorderDescription').textContent = question.part === 2 ? 'Start speaking records immediately. One-minute preparation is optional.' : 'Take a moment, then speak naturally.';
  $('recordButton').classList.remove('is-recording');
  $('recordButtonText').textContent = 'Start speaking';
  $('prepareButton').hidden = question.part !== 2;
  $('prepareButton').disabled = false;
  $('recordButton').disabled = false;
  $('typeButton').hidden = false;
  $('recordHint').textContent = 'Choose automatic transcription above, or use Show what I said after recording.';
  drawIdleWave();
}

async function nextQuestion() {
  if (state.busy) return;
  if (['starting','recording','preparing','processing','review'].includes(state.phase)) {
    showToast('Finish or explicitly discard this response before changing questions.', true); return;
  }
  if (state.lastAttempt && state.lastAttempt.evaluation?.assessment_status !== 'scored') {
    discardAnswer();
    $('studioAnchor').scrollIntoView({behavior: 'smooth', block: 'start'});
    showToast('This attempt was not scored. Answer the SAME question again.');
    return;
  }
  if (state.mode === 'mock') {
    if (state.questionIndex >= state.sequence.length) {
      showToast('Mock practice complete! Review your progress or start a new mock.');
      await changeMode('mock');
    } else showQuestion(state.sequence[state.questionIndex]);
  } else pickQuestion();
  $('studioAnchor').scrollIntoView({behavior: 'smooth', block: 'start'});
}

function startPreparation() {
  if (state.busy || state.micTester || Number(state.question?.part) !== 2 || !['idle','ready'].includes(state.phase)) return;
  state.answerQuestion = {...state.question};
  state.phase = 'preparing';
  $('recordButtonText').textContent = 'Start speaking now';
  $('prepareButton').disabled = true;
  $('recorderState').textContent = 'PREPARING';
  $('recorderTitle').textContent = 'Organise your ideas.';
  $('recorderDescription').textContent = 'Write a few quick notes while your timer runs.';
  $('timerSub').textContent = 'Preparing your long turn';
  document.querySelector('.timer-ring').classList.add('counting');
  countdown(60, 'PREPARATION', finishPreparation);
  $('prepNotes').focus();
}

function finishPreparation() {
  stopTimer();
  state.prepDone = true;
  state.phase = 'ready';
  $('prepareButton').disabled = false;
  $('clock').textContent = '02:00';
  $('timerStatus').textContent = 'RESPONSE TIME';
  $('timerSub').textContent = 'Ready for your long turn';
  $('recordButtonText').textContent = 'Start speaking';
  $('recorderState').textContent = 'READY';
  $('recorderTitle').textContent = 'Now tell your story.';
  $('recorderDescription').textContent = 'You have 2 full minutes to speak. Recording stops automatically when time is up.';
  document.querySelector('.timer-ring').classList.remove('counting');
  showToast('Preparation complete. Start speaking when ready!');
}

function drawIdleWave() {
  const canvas = $('waveform');
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#e4bbc3';
  for (let i = 0; i < 35; i++) {
    const height = 5 + 17 * Math.pow(Math.abs(Math.sin((i + 3) * 1.23)), 2);
    context.fillRect(3 + i * 8.35, (40 - height) / 2, 3.5, height);
  }
}

function selectedMicrophoneConstraints() {
  const id = $('microphoneSelect').value;
  return {audio: {
    ...(id ? {deviceId: {exact: id}} : {}),
    echoCancellation: true, noiseSuppression: false, autoGainControl: true
  }};
}

async function refreshMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const select = $('microphoneSelect');
    const current = select.value;
    const devices = (await navigator.mediaDevices.enumerateDevices())
      .filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default');
    select.replaceChildren(new Option('System default microphone', ''));
    devices.forEach((device, index) => select.add(new Option(device.label || `Microphone ${index+1}`, device.deviceId)));
    if (current && [...select.options].some(option => option.value === current)) select.value = current;
  } catch (_) { /* Device labels may be unavailable until permission is granted. */ }
}

function updateMicMeter(rms) {
  const percent = Math.min(100, Math.round(Math.sqrt(Math.max(0, rms)) * 250));
  $('micLevelFill').style.width = percent + '%';
  $('micLevelText').textContent = percent + '%';
  $('micLevelFill').classList.toggle('quiet', rms < .0008);
}

function summarizeSignal(chunks) {
  let sumSquares = 0, count = 0, peak = 0;
  for (const chunk of chunks) {
    // A downsampled energy estimate is sufficient to flag silent input quickly.
    for (let i = 0; i < chunk.length; i += 8) {
      const magnitude = Math.abs(chunk[i]);
      sumSquares += magnitude * magnitude;
      peak = Math.max(peak, magnitude);
      count++;
    }
  }
  const rms = count ? Math.sqrt(sumSquares / count) : 0;
  return {rms, peak, silent: rms < .00035 && peak < .006};
}

function micStatus(message) {
  $('micStatus').textContent = message;
}

let lastMicStatusAt = 0;
function onMicLevel(rms) {
  updateMicMeter(rms);
  // Status text is throttled; the progress bar stays live.
  const now = Date.now();
  if (now - lastMicStatusAt < 900) return;
  lastMicStatusAt = now;
  if (rms >= .0015) micStatus('Microphone signal detected ✓');
  else micStatus('Input is very quiet — speak closer or select another mic.');
}

async function toggleMicTest() {
  const button = $('testMicButton');
  if (state.micTester) {
    const tester = state.micTester;
    state.micTester = null;
    button.disabled = true;
    try {
      const {quality} = await tester.stop();
      if (quality.silent) {
        micStatus('No microphone sound detected. Check Windows Input.');
        showToast('Mic test is silent. Choose the correct microphone or adjust Windows Input volume.', true);
      } else micStatus('Microphone works! You can start speaking.');
    } catch (err) { showToast('Microphone test failed: ' + err.message, true); }
    finally {
      button.textContent = 'Test mic';
      button.disabled = false;
      $('microphoneSelect').disabled = false;
      $('recordButton').disabled = false;
      updateMicMeter(0);
      drawIdleWave();
    }
    return;
  }
  if (state.busy || ['starting','processing','recording','preparing'].includes(state.phase)) {
    showToast('Finish your current recording or preparation first.', true);
    return;
  }
  const recorder = new PCMRecorder($('waveform'), onMicLevel);
  button.disabled = true;
  try {
    await recorder.start(selectedMicrophoneConstraints());
    state.micTester = recorder;
    button.textContent = 'Stop test';
    $('recordButton').disabled = true;
    $('microphoneSelect').disabled = true;
    micStatus('Speak now: watch the green microphone level.');
    void refreshMicrophones();
  } catch (err) {
    micStatus('Microphone access failed. Check permission and device.');
    showToast(err.message || 'Microphone test failed.', true);
  } finally {button.disabled = false;}
}

function recorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  return ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find(type => MediaRecorder.isTypeSupported(type)) || '';
}

class PCMRecorder {
  constructor(canvas, onLevel = null) {
    this.canvas = canvas;
    this.onLevel = onLevel;
    this.chunks = [];
    this.live = false;
    this.raf = null;
  }

  async start(constraints = selectedMicrophoneConstraints()) {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      throw new Error('Microphone recording requires a modern browser on localhost or HTTPS.');
    }
    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    try {
      this.context = new AudioContext();
      await this.context.resume();
      this.source = this.context.createMediaStreamSource(this.stream);
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.source.connect(this.analyser);
      this.chunks = [];
      this.mediaChunks = [];
      this.levelSquares = 0; this.levelCount = 0; this.levelPeak = 0;
      const mimeType = recorderMimeType();
      if (mimeType) {
        try {
          this.mediaRecorder = new MediaRecorder(this.stream, {mimeType, audioBitsPerSecond: 32000});
          this.mediaRecorder.ondataavailable = ({data}) => {
            if (data.size) this.mediaChunks.push(data);
            // Media events also enforce the limit if background-tab timers lag.
            if (this.live && this.maxSeconds && performance.now() - this.startedAt >= this.maxSeconds * 1000)
              this.onTimeLimit?.();
          };
        } catch (_) {this.mediaRecorder = null;}
      }
      if (!this.mediaRecorder && this.context.audioWorklet && window.AudioWorkletNode) {
        const workletSource = `class PcmCollector extends AudioWorkletProcessor {
          process(inputs){const input=inputs[0];if(input && input[0]) this.port.postMessage(input[0].slice());return true;}
        }registerProcessor('ielts-pcm-collector',PcmCollector);`;
        const url = URL.createObjectURL(new Blob([workletSource], {type: 'text/javascript'}));
        try {
          await this.context.audioWorklet.addModule(url);
          this.processor = new AudioWorkletNode(this.context, 'ielts-pcm-collector');
          this.processor.port.onmessage = ({data}) => this.chunks.push(data);
        } catch (err) {
          // AudioWorklet can be blocked by browser security settings. Use the PCM fallback.
          this.processor = null;
        } finally {URL.revokeObjectURL(url);}
      }
      if (!this.mediaRecorder && !this.processor) {
        this.processor = this.context.createScriptProcessor(4096, 1, 1);
        this.processor.onaudioprocess = (event) =>
          this.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      }
      if (this.processor) {
        this.muted = this.context.createGain();
        this.muted.gain.value = 0;
        this.analyser.connect(this.processor);
        this.processor.connect(this.muted);
        this.muted.connect(this.context.destination);
      }
      this.sampleRate = this.context.sampleRate;
      this.startedAt = performance.now();
      if (this.mediaRecorder) this.mediaRecorder.start(1000);
      this.live = true;
      this.drawWave();
    } catch (err) {
      this.stream.getTracks().forEach((track) => track.stop());
      if (this.context) await this.context.close().catch(() => {});
      throw err;
    }
  }

  drawWave() {
    if (!this.live) return;
    const canvas = this.canvas;
    const ctx = canvas.getContext('2d');
    const buffer = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buffer);
    let squareSum = 0;
    for (let i = 0; i < buffer.length; i++) squareSum += buffer[i] * buffer[i];
    const rms = Math.sqrt(squareSum / buffer.length);
    this.levelSquares += rms * rms; this.levelCount++;
    for (const value of buffer) this.levelPeak = Math.max(this.levelPeak, Math.abs(value));
    this.onLevel?.(rms);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#c8102e';
    for (let i = 0; i < 35; i++) {
      let max = 0;
      for (let j = 0; j < 20; j++) max = Math.max(max, Math.abs(buffer[i * 20 + j]));
      const height = Math.max(3, Math.min(34, max * 100));
      ctx.fillRect(3 + i * 8.35, 20 - height/2, 4, height);
    }
    this.raf = requestAnimationFrame(() => this.drawWave());
  }

  async stop() {
    this.live = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    const duration = (performance.now() - this.startedAt) / 1000;
    try {
      if (this.mediaRecorder) {
        // stop() schedules the last dataavailable BEFORE stop. Never stop the
        // stream tracks or build the blob before that last chunk has arrived.
        await new Promise((resolve, reject) => {
          this.mediaRecorder.onstop = resolve;
          this.mediaRecorder.onerror = () => reject(new Error('Audio encoding failed.'));
          this.mediaRecorder.stop();
        });
        const rms = Math.sqrt(this.levelSquares / Math.max(1, this.levelCount));
        const peak = this.levelPeak;
        return {blob: new Blob(this.mediaChunks, {type: this.mediaRecorder.mimeType}),
          duration, quality: {rms, peak, silent: rms < .00035 && peak < .006, visualOnly:true}};
      }
      this.source?.disconnect();
      await this.context?.suspend();
      // Drain already posted PCM messages before releasing the context.
      await new Promise((resolve) => setTimeout(resolve, 90));
      const quality = summarizeSignal(this.chunks);
      return {...await pcmToWav(this.chunks, this.sampleRate), quality};
    } finally {
      this.source?.disconnect(); this.analyser?.disconnect();
      this.processor?.disconnect(); this.muted?.disconnect();
      this.stream?.getTracks().forEach(track => track.stop());
      await this.context?.close().catch(() => {});
      this.chunks = []; this.mediaChunks = [];
    }
  }
}

async function pcmToWav(chunks, sampleRate) {
  if (sampleRate !== 16000) {
    // OfflineAudioContext applies a real resampling filter, including anti-alias
    // filtering. Changing only the WAV header would change pitch and duration.
    const length = chunks.reduce((sum, item) => sum + item.length, 0);
    const offline = new OfflineAudioContext(1, Math.max(1, Math.round(length * 16000 / sampleRate)), 16000);
    const buffer = offline.createBuffer(1, length, sampleRate);
    const samples = buffer.getChannelData(0);
    let offset = 0;
    for (const chunk of chunks) {samples.set(chunk, offset); offset += chunk.length;}
    const source = offline.createBufferSource(); source.buffer = buffer;
    source.connect(offline.destination); source.start();
    chunks = [(await offline.startRendering()).getChannelData(0)];
    sampleRate = 16000;
  }
  const count = chunks.reduce((sum, item) => sum + item.length, 0);
  const output = new ArrayBuffer(44 + count * 2);
  const view = new DataView(output);
  const string = (offset, val) => {for (let i = 0; i < val.length; i++) view.setUint8(offset+i,val.charCodeAt(i));};
  string(0,'RIFF'); view.setUint32(4,36+count*2,true); string(8,'WAVE');
  string(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);
  view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);
  view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  string(36,'data');view.setUint32(40,count*2,true);
  let pos=44;
  for (const chunk of chunks) for (const val of chunk) {
    const n=Math.max(-1,Math.min(1,val));
    view.setInt16(pos, n<0 ? Math.round(n*32768) : Math.round(n*32767),true);
    pos += 2;
  }
  return {blob: new Blob([output],{type:'audio/wav'}), duration: count/sampleRate};
}

async function startRecording() {
  if (state.busy || ['starting','processing','recording'].includes(state.phase)) return;
  if (state.micTester) return showToast('Stop the microphone test first.', true);
  state.answerQuestion = {...state.question};
  state.answerSessionId = state.sessionId;
  state.attemptRequestId = newSessionId();
  state.phase = 'starting';
  $('prepareButton').hidden = true;
  const recorder = new PCMRecorder($('waveform'), onMicLevel);
  recorder.maxSeconds = speakingSeconds(state.answerQuestion);
  recorder.onTimeLimit = () => {void finishRecording('time_limit');};
  $('recordButton').disabled = true;
  $('recordHint').textContent = 'Checking microphone permission…';
  $('typeButton').hidden = true;
  $('microphoneSelect').disabled = true;
  $('testMicButton').disabled = true;
  try {
    await recorder.start(selectedMicrophoneConstraints());
    void refreshMicrophones();
    $('microphoneSelect').disabled = true;
    $('testMicButton').disabled = true;
    micStatus('Speak now: watch the input level.');
    state.recording = recorder;
    state.phase = 'recording';
    $('recorderState').textContent = 'RECORDING';
    $('recorderState').classList.add('recording');
    $('recorderTitle').textContent = 'Keep going!';
    $('recorderDescription').textContent = `Speak for up to ${recorder.maxSeconds} seconds. Your answer is captured automatically when time is up.`;
    $('recordButton').classList.add('is-recording');
    $('recordButtonText').textContent = 'Finish recording';
    $('recordHint').textContent = 'Live microphone • nothing is saved until you submit your answer';
    document.querySelector('.timer-ring').classList.add('recording');
    $('timerSub').textContent = 'Recording your response';
    $('typeButton').hidden = true;
    countdown(recorder.maxSeconds, 'TIME REMAINING',
      () => {void finishRecording('time_limit');}, recorder.startedAt);
  } catch (err) {state.phase='ready'; showToast(err.message || 'Cannot start microphone.', true); $('recordHint').textContent = 'You can enter your transcript manually instead.'; micStatus('Microphone could not start — check permission.');}
  finally {$('recordButton').disabled = false; if(state.phase !== 'recording') { $('typeButton').hidden = false; $('microphoneSelect').disabled = false; $('testMicButton').disabled = false; }}
}

async function finishRecording(reason = 'manual') {
  if (state.phase !== 'recording' || !state.recording) return;
  state.phase = 'processing';
  stopTimer();
  $('recordButton').disabled = true;
  $('recordButtonText').textContent = 'Preparing audio…';
  document.querySelector('.timer-ring').classList.remove('recording');
  try {
    const {blob, duration, quality} = await state.recording.stop();
    state.recording = null;
    if (duration < .3) throw new Error('The recording is too short. Please try again.');
    state.audioBlob = blob;
    state.audioQuality = quality;
    const confirmedSilent = quality.silent && !quality.visualOnly;
    $('audioWarning').hidden = !confirmedSilent;
    $('audioWarning').textContent = confirmedSilent ? 'No clear microphone signal detected in this recording. Please choose the correct microphone, test it, and record again before sending audio to Groq.' : '';
    if (confirmedSilent) { micStatus('Recording is nearly silent — choose another microphone.'); showToast('Recording contains almost no sound. Check your microphone before using Groq.', true); }
    else micStatus('Play back to confirm. Analysis checks the recorded audio for silence.');
    state.answerSeconds = Math.min(duration, speakingSeconds(state.answerQuestion));
    state.audioUrl = URL.createObjectURL(blob);
    $('playback').src = state.audioUrl;
    $('playback').muted = false;
    $('playback').volume = 1;
    $('playback').hidden = false;
    openReview();
    if (!confirmedSilent) await transcribeRecording($('autoTranscriptConsent').checked === true);
    if (reason === 'time_limit') {
      $('clock').textContent = '00:00';
      $('timerSub').textContent = 'Time is up — recording captured';
      $('recorderTitle').textContent = 'Your answer is ready.';
      $('recorderDescription').textContent = 'Recording stopped automatically. Everything you said within the time limit is ready to analyse.';
    }
  } catch (err) {state.phase='ready'; showToast(err.message, true); $('recordButtonText').textContent='Try recording again';}
  finally {$('recordButton').disabled = false; $('microphoneSelect').disabled = false; $('testMicButton').disabled = false; updateMicMeter(0);}
}

function transcriptionAvailable() {
  return Boolean(state.config?.cloud_stt_available ||
    (state.config?.local_stt_available && ['auto', 'whisper'].includes(state.config.stt_provider)));
}

async function transcribeRecording(allowCloudAudio = false) {
  const canUseOffline = state.config?.local_stt_available &&
    ['auto', 'whisper'].includes(state.config.stt_provider);
  if (state.busy || !state.audioBlob || !transcriptionAvailable() ||
      (!canUseOffline && !allowCloudAudio) ||
      $('transcriptInput').value.trim() ||
      (state.audioQuality?.silent && !state.audioQuality?.visualOnly)) return;
  const recording = state.audioBlob;
  const question = state.answerQuestion || state.question;
  state.busy = true;
  for (const id of ['evaluateButton', 'recordButton', 'discardButton', 'transcribeButton'])
    $(id).disabled = true;
  $('transcriptInput').readOnly = true;
  $('transcribeButton').hidden = false;
  $('transcribeButton').textContent = 'Transcribing...';
  $('transcriptHint').textContent = 'Turning your recording into text. Review your words here before requesting feedback.';
  analysisStatus('Transcribing your recording...');
  const form = new FormData();
  form.set('question_id', question.id);
  // This is true only after an unchecked opt-in or the explicit transcription button.
  form.set('allow_cloud_audio', String(Boolean(allowCloudAudio)));
  const mime = recording.type.split(';')[0];
  const extension = ({'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'m4a','audio/wav':'wav'})[mime] || 'wav';
  form.append('audio', recording, 'practice.' + extension);
  try {
    const result = await api('/transcribe', {method:'POST', body:form});
    if (typeof result.transcript !== 'string' || !result.transcript.trim())
      throw new Error('No words were detected. Retry transcription or type your answer.');
    $('transcriptInput').value = result.transcript;
    state.transcriptionSource = ['groq_whisper', 'local_whisper'].includes(result.transcription_source) ?
      result.transcription_source : 'manual';
    state.answerSeconds = result.duration_seconds ?? state.answerSeconds;
    $('transcriptHint').textContent = 'Here is what you said. Correct any recognition mistakes, then click Analyze my answer.';
    $('transcribeButton').hidden = true;
    $('evaluateButton').textContent = 'Analyze my answer';
    analysisStatus('Your transcript is ready to review.');
  } catch (err) {
    const message = err.message + ' Your recording is still available. Retry transcription or type your answer.';
    $('transcriptHint').textContent = message;
    $('transcribeButton').hidden = false;
    analysisStatus(message);
    showToast(message, true);
  } finally {
    state.busy = false;
    $('transcriptInput').readOnly = false;
    for (const id of ['evaluateButton', 'recordButton', 'discardButton', 'transcribeButton'])
      $(id).disabled = false;
    $('transcribeButton').textContent = 'Retry transcription';
  }
}

function openReview(typeOnly = false) {
  if (state.busy || (typeOnly && ['starting','recording','processing'].includes(state.phase))) return;
  if (!state.answerQuestion) state.answerQuestion = {...state.question};
  if (!state.answerSessionId) state.answerSessionId = state.sessionId;
  if (!state.attemptRequestId) state.attemptRequestId = newSessionId();
  if (typeOnly) {
    if (state.phase === 'preparing') stopTimer();
    state.phase = 'review';
    $('playback').hidden = true;
  } else state.phase = 'review';
  $('reviewPanel').hidden = false;
  $('resultPanel').hidden = true;
  $('recordButtonText').textContent = 'Record again';
  $('recorderState').textContent = 'RECORDED';
  $('recorderState').classList.remove('recording');
  $('recorderTitle').textContent = 'Nice work!';
  $('recorderDescription').textContent = 'Review and get your feedback below.';
  $('timerSub').textContent = 'Response captured';
  $('typeButton').hidden = true;
  $('recordHint').textContent = 'Your audio is held in memory, and is not stored by the server.';
  $('transcriptHint').textContent = state.audioBlob ?
    'Click Show what I said to transcribe this recording, or enter your words yourself.' :
    'Enter your answer here to get feedback on language and idea development.';
  $('cloudAudioNotice').hidden = !state.audioBlob || !state.config?.cloud_stt_available;
  $('transcribeButton').hidden = !state.audioBlob || !transcriptionAvailable() || Boolean($('transcriptInput').value.trim());
  $('transcribeButton').textContent = 'Show what I said';
  $('reviewPanel').scrollIntoView({behavior: 'smooth', block: 'start'});
  if (typeOnly) $('transcriptInput').focus();
}

async function onRecordClick() {
  if (state.phase === 'recording') {await finishRecording(); return;}
  if (state.phase === 'preparing') finishPreparation();
  if (state.phase === 'review') {discardAnswer(); await startRecording(); return;}
  if (state.phase === 'done') discardAnswer();
  await startRecording();
}

function discardAnswer() {
  if (['starting','processing','recording'].includes(state.phase) || state.busy) return;
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  state.audioBlob = null;
  state.audioQuality = null;
  state.answerQuestion = null;
  state.answerSessionId = '';
  state.attemptRequestId = '';
  state.lastAttempt = null;
  analysisStatus('');
  $('audioWarning').hidden = true;
  state.answerSeconds = 0;
  state.phase = 'ready';
  $('prepareButton').hidden = Number(state.question?.part) !== 2;
  $('prepareButton').disabled = false;
  $('playback').hidden = true;
  $('playback').removeAttribute('src');
  $('transcriptInput').value = '';
  state.transcriptionSource = 'manual';
  $('transcriptInput').readOnly = false;
  $('transcribeButton').hidden = true;
  $('autoTranscriptConsent').checked = false;
  $('reviewPanel').hidden = true;
  $('resultPanel').hidden = true;
  $('recordButtonText').textContent = 'Start speaking';
  $('recorderTitle').textContent = 'Give it another try.';
  $('recorderDescription').textContent = 'A fresh attempt is always a good idea.';
  $('recorderState').textContent = 'READY';
  $('typeButton').hidden = false;
  $('timerStatus').textContent = 'RESPONSE TIME';
  $('timerSub').textContent = 'Press start when ready';
  $('clock').textContent = secondsToClock(state.question.part === 2 ? 120 : state.question.part === 1 ? 45 : 60);
  drawIdleWave();
}

async function submitAttempt() {
  if (state.busy || !state.question) return;
  if (state.lastAttempt?.id) {await retryFeedback(); return;}
  const transcript = $('transcriptInput').value.trim();
  if (!transcript && !state.audioBlob) {
    showToast('Please record your answer or enter a transcript.', true);
    $('transcriptInput').focus();
    return;
  }
  const canUseOffline = state.config?.local_stt_available &&
    ['auto','whisper'].includes(state.config.stt_provider);
  const canUseGroq = state.config?.cloud_stt_available;
  if (!transcript && state.audioQuality?.silent && !state.audioQuality?.visualOnly) {
    showToast('This recording is nearly silent. Choose another mic and record again, or type your answer.', true);
    return;
  }
  if (!transcript && state.audioBlob && !(canUseOffline || canUseGroq)) {
    showToast('Speech transcription is unavailable. Configure Groq STT, or enter a transcript.', true);
    $('transcriptInput').focus();
    return;
  }
  const recordedFor = state.answerQuestion || state.question;
  if (recordedFor.id !== state.question.id) {
    showToast('Question changed after recording. Please record again for the displayed question.', true);
    return;
  }
  state.busy = true;
  state.answerSessionId ||= state.sessionId;
  state.attemptRequestId ||= newSessionId();
  $('evaluateButton').disabled = true;
  $('evaluateButton').textContent = 'Uploading audio…';
  analysisStatus('Preparing recording...');
  const form = new FormData();
  form.set('question_id', recordedFor.id);
  form.set('request_id', state.attemptRequestId);
  form.set('transcript', transcript);
  form.set('transcription_source', state.audioBlob ? state.transcriptionSource : 'manual');
  form.set('session_id', state.answerSessionId);
  // Clicking Analyze explicitly authorizes the described cloud upload, if needed.
  form.set('allow_cloud_audio', String(Boolean(!transcript && state.audioBlob && canUseGroq)));
  form.set('duration_seconds', String(state.answerSeconds));
  if (state.audioBlob) {
    const mime = state.audioBlob.type.split(';')[0];
    const extension = ({'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'m4a','audio/wav':'wav'})[mime] || 'wav';
    form.append('audio', state.audioBlob, 'practice.' + extension);
  }
  analysisStatus('Uploading audio...');
  const stopProgress = watchProgress(state.attemptRequestId);
  try {
    const attempt = await api('/attempts', {method: 'POST', body: form});
    state.lastAttempt = attempt;
    $('transcriptInput').value = attempt.transcript;
    renderAttempt(attempt);
    analysisStatus(attempt.ai_error ? 'Transcript saved. AI feedback failed: ' + attempt.ai_error : 'Completed!');
    state.phase = 'done';
    $('reviewPanel').hidden = true;
    $('resultPanel').hidden = false;
    const verdict = attempt.evaluation?.assessment_status;
    $('recorderState').textContent = verdict === 'scored' ? 'FINISHED' : verdict ? 'RETRY' : 'AI ERROR';
    $('recorderTitle').textContent = verdict === 'scored' ? 'Nice work!' :
      verdict ? 'Answer the exact question again.' : 'Your transcript was saved.';
    $('recorderDescription').textContent = verdict === 'scored' ? 'Review your feedback below.' :
      verdict ? 'This response did not qualify for a language estimate.' :
      'AI feedback is unavailable; your transcript was still saved.';
    $('resultPanel').scrollIntoView({behavior: 'smooth', block:'start'});
    await loadStats();
  } catch (err) {
    state.phase = 'review';
    const message = err.message + ' Your recording is safe in this browser. Please retry transcription.';
    analysisStatus(message); showToast(message, true);
  }
  finally {
    stopProgress();
    state.busy = false;
    $('evaluateButton').disabled = false;
    $('evaluateButton').textContent = state.lastAttempt ? 'Retry AI feedback' : 'Retry transcription';
  }
}

function analysisStatus(message) {
  $('analysisStatus').textContent = message;
  $('analysisStatus').hidden = !message;
}

function watchProgress(requestId) {
  let stopped = false, pending = false;
  const messages = {uploading:'Uploading audio...', preparing:'Preparing recording...',
    transcribing:'Transcribing with Groq Whisper...', saving_transcript:'Saving transcript...',
    evaluating:'Evaluating your answer...', saving:'Saving feedback...'};
  const timer = setInterval(async () => {
    if (stopped || pending) return;
    pending = true;
    try {
      const result = await api('/attempt-status/' + encodeURIComponent(requestId), {timeoutMs:5000});
      if (!stopped && messages[result.stage]) analysisStatus(messages[result.stage]);
    } catch (_) { /* The upload result reports connection errors; polling is optional. */ }
    finally {pending = false;}
  }, 700);
  return () => {stopped = true; clearInterval(timer);};
}

function fillList(parent, values) {
  parent.replaceChildren();
  for (const value of values) parent.append(node('li', '', value));
}

function renderAttempt(attempt) {
  $('resultTranscript').textContent = attempt.transcript || 'No transcript was saved for this answer.';
  $('resultTranscriptPanel').hidden = false;
  const playback = $('resultPlayback');
  if (state.audioUrl && state.lastAttempt?.id === attempt.id) {
    playback.src = state.audioUrl;
    playback.hidden = false;
  } else {
    playback.hidden = true;
    playback.removeAttribute('src');
  }
  const ev = attempt.evaluation;
  const verdict = ev?.assessment_status || 'legacy_unverified';
  const scored = verdict === 'scored' && ev?.scoring_eligible === true;
  const relevance = ev?.question_relevance || {};
  const statuses = {
    scored: ['ON TOPIC — SCORED', 'On-topic answer accepted.', 'scored'],
    off_topic: ['OFF TOPIC — NOT SCORED', 'Your answer is about a different question.', 'rejected'],
    partially_relevant: ['PARTIALLY RELEVANT — RETRY', 'The core of the question is missing.', 'warning'],
    unclear: ['RELEVANCE UNVERIFIED — RETRY', 'The transcript/relevance could not be verified.', 'warning'],
    insufficient_evidence: ['ANSWER TOO SHORT — RETRY', 'Not enough evidence for a cautious language band.', 'warning'],
    legacy_unverified: ['UNVERIFIED OLD RESULT', 'Older results need re-evaluation before scoring.', 'warning'],
  };
  const [originalLabel, reason, style] = statuses[verdict] || statuses.legacy_unverified;
  const taskBand = Number.isFinite(ev?.task_band) ? ev.task_band : (scored ? ev.language_estimate_band : null);
  const label = taskBand !== null && verdict === 'off_topic' ? 'OFF TOPIC — TASK BAND CAPPED AT 3.0' :
    taskBand !== null && verdict === 'partially_relevant' ? 'PARTLY RELEVANT — TASK BAND CAPPED AT 4.5' : originalLabel;
  $('resultHeading').textContent = scored ? 'Your answer has been reviewed.' :
    verdict === 'off_topic' ? 'Off-topic. A fluent answer still needs to answer the question.' : 'Answer the full question, then try again.';
  $('scoreChip').classList.toggle('not-scored', !scored);
  $('scoreLabel').textContent = taskBand !== null ? 'CURRENT PRACTICE BAND*' : 'INSUFFICIENT EVIDENCE';
  $('overallBand').textContent = taskBand ?? 'N/A';
  $('relevancePanel').hidden = !ev;
  $('relevancePanel').className = 'relevance-panel ' + style;
  $('relevanceStatus').textContent = label;
  $('relevanceReason').textContent = relevance.reason || reason;
  $('relevanceQuestion').textContent = 'Exact examiner question: ' + attempt.prompt;
  $('resultSubtitle').textContent = ev ?
    ((attempt.cloud_audio_used ? 'Groq transcribed your recording. ' : '') +
      (scored ? 'Review your language feedback and how to develop your answer.' :
        'Task relevance penalty applied. This custom practice band is not an official IELTS score. Answer the same question again.')) :
    'Your practice metrics were saved, but AI feedback was unavailable.';
  $('nextQuestion').textContent = scored ? 'Next question →' : 'Retry the SAME question ↻';
  $('criteriaGrid').replaceChildren();
  for (const [key, criterionLabel] of Object.entries(labels)) {
    const score = ev?.criteria?.[key];
    const card = node('article', 'criterion' + (!scored ? ' rejected' : ''));
    card.append(node('div', 'criterion-title', criterionLabel));
    card.append(node('div', 'criterion-score', scored ? (score?.band ?? '\u2014') : '\u2014'));
    const band = node('div', 'criterion-band');
    const progress = node('div');
    progress.style.width = `${Math.min(100, ((scored ? score?.band : 0) || 0) / 9 * 100)}%`;
    band.append(progress);
    card.append(band);
    card.append(node('p', 'criterion-details', !scored ?
      'No band assigned until you answer the exact question with enough evidence.' :
      (score?.improve || score?.evidence || 'AI feedback unavailable.')));
    $('criteriaGrid').append(card);
  }
  const development = ev?.answer_development;
  const developmentLabels = {
    well_developed:'Well developed', needs_detail:'Add detail', needs_example:'Add an example',
    answer_question_first:'Answer the question', not_assessed:'Next step',
  };
  const developmentCard = node('article', 'criterion development-card');
  developmentCard.append(node('div', 'criterion-title', 'Answer development'));
  const developmentStatus = development?.status || (
    ['off_topic','partially_relevant'].includes(verdict) ? 'answer_question_first' : 'not_assessed');
  developmentCard.append(node('div', 'criterion-score development-status',
    ev ? (developmentLabels[developmentStatus] || 'Next step') : 'Feedback unavailable'));
  const savedNextStep = scored ? (ev?.priorities?.[0] || relevance.next_step) :
    (relevance.next_step || ev?.priorities?.[0]);
  const nextStep = development?.next_step || savedNextStep ||
    (ev ? 'Add a reason or a specific example that answers this question.' :
      'Retry AI feedback to get a question-specific suggestion for your answer.');
  developmentCard.append(node('p', 'criterion-details', nextStep));
  if (development?.reason || development?.evidence_quote || development?.sentence_starter) {
    const explanation = node('details', 'development-explanation');
    explanation.append(node('summary', '', 'Why this suggestion?'));
    if (development.reason) explanation.append(node('p', 'development-reason', development.reason));
    if (development.evidence_quote)
      explanation.append(node('blockquote', 'development-evidence', development.evidence_quote));
    if (development.sentence_starter) {
      const starter = node('p', 'development-starter');
      starter.append(node('strong', '', 'Try starting with: '),
        document.createTextNode(development.sentence_starter));
      explanation.append(starter);
    }
    developmentCard.append(explanation);
  }
  $('criteriaGrid').append(developmentCard);
  const metrics = attempt.metrics;
  const displayed = [
    ['WORDS SPOKEN', metrics.word_count],
    ['EST. WORDS / MIN', metrics.estimated_wpm ?? '—'],
    ['LONG PAUSES', metrics.audio?.pause_count ?? '—'],
    ['FILLERS', metrics.filler_count],
  ];
  $('metricStrip').replaceChildren();
  for (const [name, value] of displayed) {
    const pill = node('div', 'metric-pill');
    pill.append(node('strong', '', value));
    pill.append(node('span', '', name));
    $('metricStrip').append(pill);
  }
  fillList($('strengthsList'), scored ? (ev?.strengths || []) :
    ['No language strengths graded for an unaccepted or unverified answer.']);
  fillList($('prioritiesList'), ev?.priorities?.length ? ev.priorities :
    (attempt.ai_error ? [attempt.ai_error] : metrics.practice_tips));
  $('sampleBox').hidden = !scored || !ev?.improved_answer;
  $('improvedAnswer').textContent = scored ? (ev?.improved_answer || '') : '';
  $('drillBox').hidden = !ev?.practice_drill;
  $('practiceDrill').textContent = ev?.practice_drill || '';
  const corrections = ev?.corrections || [];
  $('correctionsPanel').hidden = !corrections.length;
  $('correctionsList').replaceChildren();
  for (const correction of corrections) {
    const card = node('article','correction-card');
    card.append(node('span','correction-type',correction.type),
      node('blockquote','correction-quote',correction.quote),
      node('p','correction-fixed',correction.correction),
      node('p','correction-explanation',correction.explanation));
    $('correctionsList').append(card);
  }
  $('retryFeedback').hidden = !attempt.ai_error && verdict !== 'legacy_unverified' && verdict !== 'unclear';
  $('retryFeedback').disabled = !state.config?.ai_enabled;
  $('resultDisclaimer').textContent = ev ? (ev.task_band_notice || '') + ' Practice estimates use three language criteria. Answer development is coaching, not an additional band. AI and speech recognition can make mistakes.' :
    `${attempt.ai_error || 'AI feedback unavailable.'} These metrics are not an IELTS score.`;
}

async function retryFeedback() {
  if (state.busy || !state.lastAttempt?.id) return;
  state.busy = true;
  $('retryFeedback').disabled = true;
  $('retryFeedback').textContent = 'Retrying AI feedback…';
  $('evaluateButton').disabled = true;
  analysisStatus('Evaluating your answer...');
  const stopProgress = watchProgress(state.lastAttempt.id);
  try {
    const updated = await api('/attempts/' + encodeURIComponent(state.lastAttempt.id) + '/retry-feedback',
      {method: 'POST'});
    state.lastAttempt = updated;
    renderAttempt(updated);
    analysisStatus(updated.ai_error ? updated.ai_error : 'Completed!');
    await loadStats();
    showToast('AI feedback updated from the saved transcript. No new transcription was used.');
  } catch (err) {
    analysisStatus(err.message);
    showToast(err.message, true);
  } finally {
    stopProgress();
    state.busy = false;
    $('evaluateButton').disabled = false;
    $('retryFeedback').disabled = false;
    $('retryFeedback').textContent = 'Retry AI feedback';
  }
}

async function loadStats() {
  try {
    const stats = await api('/stats');
    state.stats = stats;
    $('heroAttempts').textContent = String(stats.total_attempts);
    $('heroMinutes').textContent = stats.total_minutes + ' min';
    $('heroAverage').textContent = stats.average_language_estimate ?? '—';
    $('insightAttempts').textContent = String(stats.total_attempts);
    $('insightMinutes').replaceChildren(document.createTextNode(String(stats.total_minutes)), node('span','', ' min'));
    $('insightBand').textContent = stats.average_language_estimate ?? '—';
    $('insightOffTopic').textContent = String(stats.off_topic_attempts ?? 0);
    renderActivity(stats.last7);
    renderParts(stats.by_part);
    renderTrend(stats.band_trend);
  } catch (err) {showToast(err.message, true);}
}

function renderActivity(days) {
  $('activityBars').replaceChildren();
  const max = Math.max(1,...days.map((day) => day.count));
  for (const day of days) {
    const group = node('div','bar-group');
    group.append(node('span','bar-value',day.count || ''));
    const bar=node('div','bar');
    bar.style.height = `${Math.max(3,(day.count/max)*140)}px`;
    bar.title=`${day.day}: ${day.count} answers`;
    group.append(bar);
    group.append(node('small','',new Date(day.day + 'T12:00:00').toLocaleDateString(undefined,{weekday:'short'})));
    $('activityBars').append(group);
  }
}

function renderParts(byPart) {
  $('partsBars').replaceChildren();
  const max=Math.max(1,...Object.values(byPart).map(Number));
  for(let p=1;p<=3;p++) {
    const count=Number(byPart[String(p)]||0);
    const row=node('div','part-row');
    const heading=node('div','part-row-head');
    heading.append(node('span','',`Part ${p}`),node('strong','',`${count} answers`));
    row.append(heading);
    const progress=node('div','part-progress');
    const fill=node('div');fill.style.width=`${count/max*100}%`;
    progress.append(fill);row.append(progress);
    $('partsBars').append(row);
  }
}

function renderTrend(trend) {
  $('bandTrend').replaceChildren();
  if (!trend.length) {
    $('bandTrend').append(node('div','trend-empty',
      'A language estimate trend appears after Groq reviews at least one complete transcript.'));
    return;
  }
  for (const value of trend) {
    const row=node('div','trend-line');
    row.append(node('time','',shortDate(value.created_at)));
    const bg=node('div','trend-fill');
    const bar=node('span');bar.style.width=`${value.estimated_band/9*100}%`;
    bg.append(bar);row.append(bg);
    row.append(node('strong','',value.estimated_band));
    $('bandTrend').append(row);
  }
}

async function loadHistory() {
  try {
    const result = await api('/attempts?limit=100');
    state.history = result.attempts;
    renderHistory();
  } catch (err) {showToast(err.message, true);}
}

function renderHistory() {
  const list = $('historyList');
  list.replaceChildren();
  if (!state.history.length) {
    const empty=node('div','empty');
    empty.append(node('span','empty-mark','✦'),node('h3','','Your practice story starts here.'),
      node('p','','Try your first question and your learning history will appear here.'));
    list.append(empty);
    return;
  }
  for (const item of state.history) {
    const row=node('article','history-item');
    const content=node('div');
    const tags=node('div','history-tags');
    tags.append(node('span','history-part',`PART ${item.part}`),
      node('span','',item.topic),node('span','',shortDate(item.created_at)));
    const verdict = item.evaluation?.assessment_status || 'legacy_unverified';
    const valid = verdict === 'scored' && item.evaluation?.scoring_eligible === true;
    tags.append(node('span', 'history-verdict ' + (valid ? 'scored' :
      verdict === 'off_topic' ? 'rejected' : 'warning'),
      valid ? 'ON TOPIC' : verdict === 'off_topic' ?
        `OFF TOPIC · ${item.evaluation?.task_band ?? 'N/A'}` :
        verdict === 'partially_relevant' ? `PARTLY RELEVANT · ${item.evaluation?.task_band ?? 'N/A'}` : 'NOT SCORED'));
    content.append(tags,node('h3','',item.prompt),node('p','',
      `${item.metrics.word_count} words · ${Math.round(item.duration_seconds)} seconds · ${Number.isFinite(item.evaluation?.task_band) ? `Practice band ${item.evaluation.task_band}` : valid ? `Language estimate ${item.language_estimate_band}` : 'NOT SCORED'}`));
    row.append(content);
    const button=node('button','','View details');
    button.type='button';
    button.addEventListener('click', () => {
      const existing=row.querySelector('.history-expanded');
      if (existing) {existing.remove();button.textContent='View details';return;}
      const detail=node('div','history-expanded');
      detail.append(node('strong','','Your answer\n'),document.createTextNode(item.transcript));
      if(item.evaluation) {
        detail.append(node('strong','','\n\nCoaching priorities\n'));
        detail.append(document.createTextNode(item.evaluation.priorities.join('\n• ')));
        for (const correction of item.evaluation.corrections || []) {
          detail.append(node('blockquote','correction-quote',correction.quote),
            node('p','correction-fixed',correction.correction),
            node('p','correction-explanation',correction.explanation));
        }
      } else detail.append(node('p','',item.ai_error || 'No AI assessment.'));
      row.append(detail);button.textContent='Hide details';
    });
    row.append(button);
    if (state.config?.ai_enabled && ((!item.evaluation && item.ai_error) || verdict === 'legacy_unverified' || verdict === 'unclear')) {
      const retry = node('button', 'outline-button', 'Retry AI feedback');
      retry.type = 'button';
      retry.addEventListener('click', async () => {
        if (state.busy) return;
        state.busy = true;
        retry.disabled = true;
        retry.textContent = 'Retrying…';
        try {
          const updated = await api('/attempts/' + encodeURIComponent(item.id) + '/retry-feedback',
            {method: 'POST'});
          const index = state.history.findIndex((entry) => entry.id === item.id);
          if (index !== -1) state.history[index] = updated;
          renderHistory();
          await loadStats();
          showToast('Feedback updated from saved transcript. Whisper was not called again.');
        } catch (err) {
          showToast(err.message, true);
          retry.disabled = false;
          retry.textContent = 'Retry AI feedback';
        } finally {state.busy = false;}
      });
      row.append(retry);
    }
    list.append(row);
  }
}

async function exportHistory() {
  try {
    const records=[];
    for (let offset=0;offset<10000;offset+=100) {
      const data=await api(`/attempts?limit=100&offset=${offset}`);
      records.push(...data.attempts);
      if(data.attempts.length<100) break;
    }
    if (!records.length) {showToast('No attempts to export yet.');return;}
    const blob=new Blob([JSON.stringify({exported_at:new Date().toISOString(),attempts:records},null,2)],
      {type:'application/json'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download='ielts-speaking-history.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    showToast(`Exported ${records.length} attempts.`);
  } catch (err) {showToast(err.message,true);}
}

async function clearHistory() {
  if (!window.confirm('Permanently erase every saved transcript, score and practice metric from this local database?')) return;
  try {
    const result=await api('/attempts',{method:'DELETE'});
    state.history=[];
    renderHistory();
    await loadStats();
    showToast(`Deleted ${result.deleted} local practice attempts.`);
  } catch (err) {showToast(err.message,true);}
}

function speakQuestion() {
  if (!('speechSynthesis' in window)) {
    showToast('Your browser does not support text-to-speech.',true);return;
  }
  speechSynthesis.cancel();
  const text=state.question?.prompt;
  if (!text) return;
  const utterance=new SpeechSynthesisUtterance(text);
  utterance.lang='en-GB';utterance.rate=.91;utterance.pitch=1;
  speechSynthesis.speak(utterance);
}

async function openSavedFeedback(identifier) {
  if (state.busy || ['starting','processing','recording','preparing'].includes(state.phase))
    throw new Error('Finish the current recording before opening saved feedback.');
  state.busy = true;
  analysisStatus('Loading saved feedback...');
  try {
    const saved = identifier === 'latest' ?
      (await api('/attempts?limit=1')).attempts?.[0] :
      await api('/attempts/' + encodeURIComponent(identifier));
    if (!saved) throw new Error('No saved feedback was found.');
    const mode = String(saved.part);
    const data = await api('/questions?part=' + encodeURIComponent(mode));
    state.mode = mode;
    state.questions = data.questions;
    state.sequence = [];
    fillTopics(data.topics || []);
    for (const button of document.querySelectorAll('.mode-card')) {
      const selected = button.dataset.mode === mode;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    const snapshot = saved.metrics?.question_snapshot;
    const question = state.questions.find(item => item.id === saved.question_id) ||
      (snapshot?.id === saved.question_id ? snapshot : {
        id:saved.question_id, part:saved.part, topic:saved.topic, prompt:saved.prompt, cues:[],
      });
    showQuestion(question);
    state.answerQuestion = {...question};
    state.answerSessionId = saved.session_id;
    state.attemptRequestId = saved.id;
    state.lastAttempt = saved;
    state.answerSeconds = saved.duration_seconds;
    state.transcriptionSource = saved.transcription_source || 'manual';
    $('transcriptInput').value = saved.transcript;
    renderAttempt(saved);
    state.phase = 'done';
    $('reviewPanel').hidden = true;
    $('resultPanel').hidden = false;
    $('recordButtonText').textContent = 'Record again';
    $('recorderState').textContent = 'SAVED';
    $('recorderTitle').textContent = 'Your saved feedback';
    $('recorderDescription').textContent = 'Showing your saved answer with the current feedback interface.';
    analysisStatus('Saved feedback loaded. No new recording or AI request was made.');
    setPage('practice');
    $('resultPanel').scrollIntoView({behavior:'smooth',block:'start'});
  } finally {
    state.busy = false;
  }
}

async function initialize() {
  state.sessionId=newSessionId();
  for (const button of document.querySelectorAll('.nav-item')) {
    button.addEventListener('click',()=>setPage(button.dataset.page));
  }
  for (const button of document.querySelectorAll('.mode-card')) {
    button.addEventListener('click',()=>{void changeMode(button.dataset.mode);});
  }
  for (const id of ['heroStart','sidebarStart']) $(id).addEventListener('click',()=>{
    if(state.page!=='practice')setPage('practice');
    $('studioAnchor').scrollIntoView({behavior:'smooth',block:'start'});
  });
  $('topicSelect').addEventListener('change',()=>{
    if (['starting','recording','preparing','processing','review'].includes(state.phase) || state.busy) {
      $('topicSelect').value = state.activeTopic;
      return showToast('Finish or discard this response before changing the question.', true);
    }
    state.activeTopic = $('topicSelect').value;
    state.chosenIds.clear();state.questionIndex=0;pickQuestion();
  });
  $('shuffleQuestion').addEventListener('click',()=>{
    if(['starting','recording','preparing','processing','review'].includes(state.phase)||state.busy)
      return showToast('Finish this response first.',true);
    if(state.mode==='mock') return showToast('Mock questions advance in sequence.',true);
    pickQuestion();
  });
  $('recordButton').addEventListener('click',()=>{void onRecordClick();});
  $('prepareButton').addEventListener('click',startPreparation);
  $('testMicButton').addEventListener('click',()=>{void toggleMicTest();});
  $('microphoneSelect').addEventListener('change',()=>{micStatus('Microphone selected. Use Test mic to confirm.');});
  navigator.mediaDevices?.addEventListener?.('devicechange',()=>{void refreshMicrophones();});
  void refreshMicrophones();
  $('typeButton').addEventListener('click',()=>openReview(true));
  $('discardButton').addEventListener('click',discardAnswer);
  $('evaluateButton').addEventListener('click',()=>{void submitAttempt();});
  $('transcribeButton').addEventListener('click',()=>{void transcribeRecording(true);});
  $('retryFeedback').addEventListener('click',()=>{void retryFeedback();});
  $('nextQuestion').addEventListener('click',()=>{void nextQuestion();});
  $('reviewAgain').addEventListener('click',()=>{
    $('reviewPanel').hidden=false;
    $('reviewPanel').scrollIntoView({behavior:'smooth',block:'start'});
  });
  $('speakQuestion').addEventListener('click',speakQuestion);
  $('exportHistory').addEventListener('click',()=>{void exportHistory();});
  $('clearHistory').addEventListener('click',()=>{void clearHistory();});
  drawIdleWave();
  try {
    state.config=await api('/config');
    const enabled=state.config.ai_enabled;
    $('aiStatus').classList.toggle('offline',!enabled);
    $('aiStatus').replaceChildren(node('span','status-indicator'),
      document.createTextNode(enabled ? 'Groq AI configured' : 'Practice mode · AI off'));
    if(!state.config.stt_available) {
      $('transcriptHint').textContent='Enter your transcript manually to get practice metrics.';
    }
  } catch (err) {showToast(err.message,true);}
  await Promise.all([changeMode('1'),loadStats()]);
  const requestedFeedback = new URLSearchParams(window.location.search).get('feedback');
  if (requestedFeedback) {
    try {await openSavedFeedback(requestedFeedback);}
    catch (err) {analysisStatus(err.message);showToast(err.message,true);}
  }
}

document.addEventListener('DOMContentLoaded',()=>{void initialize();});
