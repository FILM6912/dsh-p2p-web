'use strict';
(() => {
  function takeHash() {
    const hash = location.hash;
    if (hash) history.replaceState(null, '', location.href.split('#')[0]);
    return hash.startsWith('#o=') ? hash.slice(3) : '';
  }
  let initial = takeHash();
  const $ = id => document.getElementById(id);
  const encoder = new TextEncoder();
  const notice = (text = '') => {
    $('error').textContent = text;
    $('error').hidden = !text;
  };
  const state = (text, mode = 'pending') => {
    $('status').textContent = text;
    document.body.dataset.state = mode;
  };
  let current = null;
  function stop(error = '') {
    const previous = current;
    current = null;
    if (previous) {
      clearTimeout(previous.deadline);
      clearTimeout(previous.retry);
      previous.channel?.close();
      previous.pc?.close();
    }
    for (const key of ['answer','offer','message']) $(key).value = '';
    $('messages').replaceChildren();
    $('code').textContent = $('info').textContent = '';
    $('info').hidden = $('pair').hidden = $('chat').hidden = $('disconnect').hidden = true;
    $('send').disabled = $('message').disabled = true;
    $('start').hidden = $('accept').disabled = $('paste').disabled = $('offer').disabled = false;
    $('copy').textContent = 'คัดลอกรหัสตอบกลับ';
    state('ยังไม่เชื่อมต่อ', 'idle');
    notice(error);
  }
  async function unpack(input) {
    const token = input.trim().split('#o=').pop().replace(/\s+/g,'');
    if (token.length > 32768 || !/^[\w-]+={0,2}$/.test(token)) throw Error('format');
    const bytes = Uint8Array.from(atob(token.replace(/-/g,'+').replace(/_/g,'/')), x => x.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const decoder = new TextDecoder('utf-8', {fatal:true});
    let output = '', length = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 65536) { await reader.cancel(); throw Error('size'); }
      output += decoder.decode(value, {stream:true});
    }
    output += decoder.decode();
    const sections = output.match(/^m=.*/gm) || [];
    if (!output.startsWith('v=0') || sections.length !== 1 || !sections[0].startsWith('m=application ')) throw Error('sdp');
    return output;
  }
  async function pack(sdp) {
    const stream = new Blob([encoder.encode(sdp)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  }
  function gather(pc) {
    return new Promise(resolve => {
      function end() {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
      function check() { if (pc.iceGatheringState === 'complete') end(); }
      const timer = setTimeout(end,5000);
      pc.addEventListener('icegatheringstatechange',check);
      check();
    });
  }
  function append(text, mine) {
    const log = $('messages');
    const line = document.createElement('p');
    if (mine) line.className = 'mine';
    line.textContent = text;
    log.append(line);
    if (log.childElementCount > 200) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  function sync(session) {
    if (session !== current) return;
    const online = session.pc.connectionState === 'connected' && session.channel?.readyState === 'open';
    if (!session.ready || !session.displayed || !online) {
      $('message').disabled = $('send').disabled = true;
      if (online) state('รออนุมัติจากคอมพิวเตอร์');
      return;
    }
    clearTimeout(session.deadline);
    $('pair').hidden = true;
    $('chat').hidden = false;
    $('answer').value = '';
    $('message').disabled = false;
    $('send').disabled = !$('message').value.trim();
    state('เชื่อมต่อแล้ว','online');
  }
  function attach(session, channel) {
    if (current !== session || session.channel) return channel.close();
    session.channel = channel;
    channel.onopen = () => sync(session);
    channel.onclose = channel.onerror = () => {
      if (current === session) stop('ช่องทางสื่อสารถูกปิด โปรดสร้างคำเชิญใหม่');
    };
    channel.onmessage = event => {
      if (session !== current || typeof event.data !== 'string' || event.data.length > 30000) return;
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data?.type === 'ready') {
        session.ready = true;
        sync(session);
      } else if (typeof data?.text === 'string' && data.text.length <= 4000) {
        if (data.type === 'message' && session.ready) append(data.text, false);
        if (data.type === 'status') {
          $('info').hidden = !data.text;
          $('info').textContent = data.text;
        }
      }
    };
  }
  async function accept() {
    if (current) return;
    if (!window.crypto?.subtle || !window.RTCPeerConnection || !window.CompressionStream || !window.DecompressionStream) {
      return notice('โปรดเปิดผ่าน HTTPS ด้วย Chrome หรือ Safari รุ่นล่าสุด หรืออัปเดต Android System WebView');
    }
    const session = current = {ready:false, displayed:false};
    $('accept').disabled = $('paste').disabled = $('offer').disabled = true;
    $('disconnect').hidden = false;
    notice();
    state('กำลังตรวจคำเชิญ');
    let error = 'รหัสเชิญไม่ถูกต้อง กรุณาคัดลอกลิงก์หรือรหัสจากคอมพิวเตอร์ให้ครบ';
    try {
      const offer = await unpack($('offer').value);
      if (current !== session) return;
      const pc = session.pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
      pc.ondatachannel = e => attach(session,e.channel);
      pc.onconnectionstatechange = () => {
        if (current !== session) return;
        clearTimeout(session.retry);
        if (['failed','closed'].includes(pc.connectionState)) return stop('เชื่อมต่อโดยตรงไม่ได้ ลองใช้ Wi-Fi เดียวกันแล้วสร้างคำเชิญใหม่');
        if (pc.connectionState === 'disconnected') {
          state('กำลังเชื่อมต่อใหม่');
          session.retry = setTimeout(() => { if (current === session) stop('ขาดการเชื่อมต่อ กรุณาจับคู่ใหม่'); },15000);
        }
        sync(session);
      };
      await pc.setRemoteDescription({type:'offer',sdp:offer});
      if (current !== session) return;
      state('กำลังสร้างคำตอบ');
      error = 'สร้างคำตอบไม่ได้ กรุณาสร้างคำเชิญใหม่และตรวจการเชื่อมต่ออินเทอร์เน็ต';
      await pc.setLocalDescription(await pc.createAnswer());
      await gather(pc);
      if (current !== session) return;
      const answer = pc.localDescription.sdp;
      const [token,hash] = await Promise.all([pack(answer),crypto.subtle.digest('SHA-256',encoder.encode(offer+'|'+answer))]);
      if (current !== session) return;
      $('answer').value = token;
      $('code').textContent = Array.from(new Uint8Array(hash,0,4),x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();
      $('offer').value = '';
      $('start').hidden = true;
      $('pair').hidden = false;
      state('รอคอมพิวเตอร์');
      session.deadline = setTimeout(() => { if (current === session) stop('หมดเวลาจับคู่ โปรดสร้างคำเชิญใหม่'); },300000);
      session.displayed = true;
      sync(session);
    } catch { if (session === current) stop(error); }
  }
  window.addEventListener('DOMContentLoaded', () => {
    $('offer').value = initial;
    initial = '';
    $('accept').onclick = accept;
    $('disconnect').onclick = () => stop();
    $('paste').onclick = async () => {
      try {
        const text = window.DshClipboard ? DshClipboard.readText() : await navigator.clipboard.readText();
        if (current) return;
        if (!text || text.length > 32768) throw Error('clipboard');
        $('offer').value = text;
        notice();
      } catch { notice('อ่านคลิปบอร์ดไม่ได้ แตะช่องรหัสค้างไว้แล้วเลือก “วาง”'); }
    };
    $('copy').onclick = async () => {
      const session = current;
      try {
        const text = $('answer').value;
        if (!text) return;
        if (window.DshClipboard) { if (!DshClipboard.writeText(text)) throw Error('copy'); }
        else await navigator.clipboard.writeText(text);
        if (current !== session) return;
        notice();
        $('copy').textContent = 'คัดลอกแล้ว ✓';
      } catch {
        $('answer').select();
        notice('คัดลอกอัตโนมัติไม่ได้ แตะช่องคำตอบค้างไว้แล้วคัดลอกทั้งหมด');
      }
    };
    $('message').oninput = () => { if (current?.ready) sync(current); };
    $('composer').onsubmit = event => {
      event.preventDefault();
      const text = $('message').value;
      if (!current?.ready || $('message').disabled || !text.trim() || text.length > 4000) return;
      const channel = current.channel;
      if (channel?.readyState !== 'open' || channel.bufferedAmount > 262144) return notice('ยังส่งไม่ได้ กรุณารอสักครู่แล้วลองใหม่');
      try { channel.send(JSON.stringify({type:'message',text})); }
      catch { return notice('ส่งไม่สำเร็จ โปรดลองอีกครั้ง'); }
      notice();
      append(text,true);
      $('message').value = '';
      sync(current);
    };
    window.addEventListener('hashchange', () => {
      const invitation = takeHash();
      if (!current && invitation) $('offer').value = invitation;
    });
    window.addEventListener('pagehide', () => stop());
  });
})();
