(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const clock = $('clock');
  const log = $('event-log');
  const dialog = $('module-dialog');
  const quotes = [
    'Любое большое открытие начинается с любопытства.',
    'Неизведанное — это не препятствие. Это приглашение.',
    'Самый короткий путь к открытию — задать правильный вопрос.',
    'Вселенная полна ответов. Главное — не забыть записать вопросы.',
    'Большие экспедиции начинаются с маленького шага.'
  ];
  const ideas = [
    'Создать карту мест, которые хочется однажды посетить.',
    'Придумать собственный язык и алфавит для далёкой цивилизации.',
    'Составить каталог необычных изобретений будущего.',
    'Спроектировать автономную исследовательскую станцию.',
    'Придумать историю загадочного сигнала из глубин космоса.',
    'Создать коллекцию звуков вымышленной планеты.',
    'Нарисовать карту созвездий и дать им собственные названия.'
  ];
  const modules = {
    universe: {kicker:'01 / НАВИГАЦИЯ',title:'Карта вселенной',description:'Пока это навигационный центр будущей карты. Здесь будут появляться твои проекты, идеи и открытия — как звёздные системы, связанные маршрутами.',body:'<div class="idea-output">Карта готовится к развёртыванию. Следующий этап — интерактивное звёздное поле, где можно создавать собственные звёзды и соединять их маршрутами.</div>'},
    archive: {kicker:'02 / ПАМЯТЬ',title:'Бортовой архив',description:'Личные записи экспедиции сохраняются в этом браузере на твоём компьютере. Никакой регистрации и отправки данных в интернет.',body:'<form class="archive-form" id="archive-form"><input id="archive-title" maxlength="90" placeholder="Название записи" required><textarea id="archive-text" maxlength="3000" placeholder="Что нужно сохранить?"></textarea><button class="action-button" type="submit">СОХРАНИТЬ В АРХИВ</button></form><div class="saved-list" id="archive-list"></div>'},
    missions: {kicker:'03 / ЗАДАЧИ',title:'Журнал миссий',description:'Фиксируй задачи экспедиции, отмечай выполненные этапы и наблюдай за ходом своих проектов.',body:'<form class="mission-form" id="mission-form"><input id="mission-title" maxlength="120" placeholder="Название миссии" required><button class="action-button" type="submit">ДОБАВИТЬ МИССИЮ</button></form><div class="saved-list" id="mission-list"></div>'},
    lab: {kicker:'04 / ЭКСПЕРИМЕНТЫ',title:'Научная лаборатория',description:'Генератор случайных идей для тех случаев, когда хочется придумать что-нибудь необычное.',body:'<button class="action-button" id="generate-idea">ЗАПУСТИТЬ ГЕНЕРАТОР</button><div class="idea-output" id="idea-output">Лаборатория ожидает запуска эксперимента.</div>'}
  };
  const read = (key) => { try { return JSON.parse(localStorage.getItem('odyssey_'+key) || '[]'); } catch { return []; } };
  const write = (key, value) => localStorage.setItem('odyssey_'+key, JSON.stringify(value));
  function addLog(message) {
    const row = document.createElement('div'); row.className='log-entry';
    const time = document.createElement('time'); time.textContent='СЕЙЧАС';
    const dot = document.createElement('span'); dot.className='log-dot';
    const p = document.createElement('p'); p.textContent=message;
    row.append(time,dot,p); log.prepend(row);
    while(log.children.length>5) log.lastElementChild.remove();
  }
  function updateClock(){clock.textContent=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date());}
  updateClock(); setInterval(updateClock,1000);

  function renderArchive(){
    const list=$('archive-list'); if(!list)return; list.replaceChildren();
    const items=read('archive');
    if(!items.length){const empty=document.createElement('div');empty.className='saved-item';empty.textContent='Архив пока пуст. Создай первую запись.';list.append(empty);return;}
    items.slice().reverse().forEach(item=>{const el=document.createElement('div');el.className='saved-item';const title=document.createElement('strong');title.textContent=item.title;const body=document.createElement('div');body.textContent=item.text;const date=document.createElement('small');date.textContent=item.date;el.append(title,body,date);list.append(el);});
  }
  function renderMissions(){
    const list=$('mission-list'); if(!list)return; list.replaceChildren();
    const items=read('missions');
    if(!items.length){const empty=document.createElement('div');empty.className='saved-item';empty.textContent='Активных миссий пока нет.';list.append(empty);return;}
    items.slice().reverse().forEach((item,index)=>{const originalIndex=items.length-1-index;const el=document.createElement('label');el.className='saved-item';const cb=document.createElement('input');cb.type='checkbox';cb.checked=item.done;cb.addEventListener('change',()=>{const all=read('missions');all[originalIndex].done=cb.checked;write('missions',all);renderMissions();});const title=document.createElement('span');title.textContent=' '+item.title; if(item.done)title.style.textDecoration='line-through';const date=document.createElement('small');date.textContent=item.date;el.append(cb,title,date);list.append(el);});
  }
  function openModule(key){
    const m=modules[key];if(!m)return;
    $('dialog-kicker').textContent=m.kicker;$('dialog-title').textContent=m.title;$('dialog-description').textContent=m.description;$('dialog-content').innerHTML=m.body;
    if(key==='archive'){
      renderArchive();$('archive-form').addEventListener('submit',e=>{e.preventDefault();const title=$('archive-title').value.trim(),text=$('archive-text').value.trim();if(!title)return;const items=read('archive');items.push({title,text,date:new Date().toLocaleString('ru-RU')});write('archive',items);$('archive-form').reset();renderArchive();addLog('В бортовой архив добавлена запись: '+title);});
    }
    if(key==='missions'){
      renderMissions();$('mission-form').addEventListener('submit',e=>{e.preventDefault();const title=$('mission-title').value.trim();if(!title)return;const items=read('missions');items.push({title,done:false,date:new Date().toLocaleString('ru-RU')});write('missions',items);$('mission-form').reset();renderMissions();addLog('В журнал добавлена миссия: '+title);});
    }
    if(key==='lab')$('generate-idea').addEventListener('click',()=>{$('idea-output').textContent=ideas[Math.floor(Math.random()*ideas.length)];addLog('Научная лаборатория сгенерировала новую идею.');});
    dialog.showModal();addLog('Открыт модуль: '+m.title+'.');
  }
  document.querySelectorAll('[data-module]').forEach(button=>button.addEventListener('click',()=>openModule(button.dataset.module)));
  $('dialog-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
  $('new-quote').addEventListener('click',()=>{const q=quotes[Math.floor(Math.random()*quotes.length)];document.querySelector('.quote').textContent='«'+q+'»';addLog('Получено новое сообщение бортового ИИ.');});
  let soundOn=false,audioContext=null;
  $('sound-toggle').addEventListener('click',()=>{soundOn=!soundOn;$('sound-toggle').style.background=soundOn?'#17465a':'#102236';$('sound-toggle').title=soundOn?'Выключить звуковые сигналы':'Включить звуковые сигналы';if(soundOn){try{audioContext=audioContext||new(window.AudioContext||window.webkitAudioContext)();const osc=audioContext.createOscillator(),gain=audioContext.createGain();osc.frequency.value=660;gain.gain.value=.035;osc.connect(gain);gain.connect(audioContext.destination);osc.start();osc.stop(audioContext.currentTime+.12);}catch{}}});
  // Lightweight procedural starfield: no libraries, images or network requests.
  const canvas=$('starfield'),ctx=canvas.getContext('2d');let stars=[];
  function resize(){const dpr=Math.min(devicePixelRatio||1,2);canvas.width=Math.floor(innerWidth*dpr);canvas.height=Math.floor(innerHeight*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);stars=Array.from({length:Math.min(180,Math.floor(innerWidth/7))},()=>({x:Math.random()*innerWidth,y:Math.random()*innerHeight,r:Math.random()*1.25+.2,a:Math.random()*.55+.15,s:Math.random()*.18+.025}));}
  function draw(){ctx.clearRect(0,0,innerWidth,innerHeight);for(const star of stars){star.a+=Math.sin(Date.now()*.0007+star.x)*.001;ctx.globalAlpha=Math.max(.12,Math.min(.8,star.a));ctx.fillStyle='#b9e8f4';ctx.beginPath();ctx.arc(star.x,star.y,star.r,0,Math.PI*2);ctx.fill();star.y-=star.s;if(star.y<0){star.y=innerHeight;star.x=Math.random()*innerWidth;}}ctx.globalAlpha=1;requestAnimationFrame(draw);}
  addEventListener('resize',resize);resize();draw();
})();