
(function () {
  'use strict';

  // Удаляем сохранённые ширины из отменённого эксперимента; таблицы снова рассчитываются пропорционально.
  try { localStorage.removeItem('uchetGsmTableColumnWidthsV3'); } catch (_) {}

  var STORAGE_KEY = 'waybills_v2';
  var IMPORT_REGION_KEY = 'uchet_gsm_import_regions_v1';
  var importRegions = loadImportRegions();
  var calibrationSrc = '';
  var calibrationZoom = 1;
  var calibrationPreviewObjectUrl = '';
  var calibrationPointer = null;
  var activeRegionField = 'date';
  var importFieldDefs = [
    {key:'number',label:'Номер путевого листа'}, {key:'date',label:'Дата'}, {key:'car',label:'Автомобиль'}, {key:'driver',label:'Водитель'},
    {key:'odoStart',label:'Одометр при выезде'}, {key:'odoEnd',label:'Одометр при возврате'},
    {key:'fuelStart',label:'Остаток газа при выезде'}, {key:'fuelIssued',label:'Выдано газа'},
    {key:'fuelEnd',label:'Остаток газа при возврате'}, {key:'route',label:'Маршрут / задание'}
  ];

var StorageModule=window.UchetGsmStorage;
  var createDefaultOrganization=StorageModule.createDefaultOrganization;
  var printHtmlInFrame=window.UchetGsmPrinting.printHtmlInFrame;
  var state = {
    waybills: [],
    waybillCounters: {},
    repairs: [],
    reminders: [],
    editingRepairId: null,
    cars: [],
    models: [],
    drivers: [],
    organization: createDefaultOrganization(),
    editingId: null,
    filters: { search: '', from: '', to: '', month: '' },
  };

  function $(id) { return document.getElementById(id); }

  var nextEntityId=StorageModule.createIdGenerator(function(){return state;});

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Миниатюра автомобиля берётся из изображения его модели в справочнике.
  function carThumbnailHtml(carId) {
    var car=state.cars.find(function(item){return String(item.id)===String(carId);});
    if(!car)return '';
    var model=state.models.find(function(item){return String(item.id)===String(car.modelId);});
    return model&&model.image
      ? '<img src="'+esc(model.image)+'" alt="" width="18" height="18" loading="lazy">'
      : '';
  }

  // Мгновенные подсказки для длинного текста в таблице журнала.
  var instantJournalTooltip = null;
  var instantJournalTooltipTarget = null;
  function getInstantJournalTooltip() {
    if (instantJournalTooltip) return instantJournalTooltip;
    instantJournalTooltip = document.createElement('div');
    instantJournalTooltip.className = 'instant-journal-tooltip';
    instantJournalTooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(instantJournalTooltip);
    return instantJournalTooltip;
  }
  function positionInstantJournalTooltip(event) {
    if (!instantJournalTooltip || !instantJournalTooltipTarget) return;
    var gap = 12;
    var rect = instantJournalTooltip.getBoundingClientRect();
    var left = event.clientX + gap;
    var top = event.clientY + gap;
    if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - gap;
    if (top + rect.height > window.innerHeight - 8) top = event.clientY - rect.height - gap;
    instantJournalTooltip.style.left = Math.max(8, left) + 'px';
    instantJournalTooltip.style.top = Math.max(8, top) + 'px';
  }
  document.addEventListener('mouseover', function(event) {
    var target = event.target.closest && event.target.closest('[data-instant-tooltip]');
    if (!target || target === instantJournalTooltipTarget) return;
    instantJournalTooltipTarget = target;
    var tip = getInstantJournalTooltip();
    tip.textContent = target.getAttribute('data-instant-tooltip') || '';
    tip.classList.add('is-visible');
    positionInstantJournalTooltip(event);
  });
  document.addEventListener('mousemove', function(event) {
    if (instantJournalTooltipTarget) positionInstantJournalTooltip(event);
  });
  document.addEventListener('mouseout', function(event) {
    if (!instantJournalTooltipTarget) return;
    var related = event.relatedTarget;
    if (related && instantJournalTooltipTarget.contains(related)) return;
    if (event.target === instantJournalTooltipTarget || instantJournalTooltipTarget.contains(event.target)) {
      if (instantJournalTooltip) instantJournalTooltip.classList.remove('is-visible');
      instantJournalTooltipTarget = null;
    }
  });

  function parseNum(v) {
    if (v === null || v === undefined) return NaN;
    var s = String(v).trim().replace(',', '.');
    if (s === '' || !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return NaN;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }
  function num(v) { var n = parseNum(v); return isNaN(n) ? 0 : n; }
  function fmtNum(n, digits) {
    if (digits === undefined) digits = 2;
    if (!isFinite(n)) n = 0;
    return Number(n).toLocaleString('ru-RU', { maximumFractionDigits: digits });
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var p = String(iso).split('-');
    if (p.length !== 3) return iso;
    return p[2] + '.' + p[1] + '.' + p[0];
  }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  var WaybillModule=window.UchetGsmWaybills;
  var calc=WaybillModule.calculate;
  var waybillStatusLabel=WaybillModule.statusLabel;
  var ImportUtils=window.UchetGsmImportUtils;
  var extractExactWaybillNumber=ImportUtils.extractExactWaybillNumber;
  var matchOcrDictionaryValue=ImportUtils.matchOcrDictionaryValue;
  var firstRecognizedNumber=ImportUtils.firstRecognizedNumber;

  // Бензин списывается один раз за календарную дату на автомобиль,
  // если на эту дату оформлен хотя бы один путевой лист.
  function petrolByWaybill(rows) {
    var seen = {};
    var result = {};
    rows.slice().sort(function(a, b) {
      return String(a.date || '').localeCompare(String(b.date || '')) ||
        ((Number(a.id) || 0) - (Number(b.id) || 0));
    }).forEach(function (w) {
      var key = String(w.carId != null ? w.carId : w.car) + '|' + String(w.date || '');
      if (!seen[key]) {
        seen[key] = true;
        result[w.id] = 1;
      } else {
        result[w.id] = 0;
      }
    });
    return result;
  }

  function waybillYear(date) {
    var match = String(date || '').match(/^(\d{4})-/);
    return match ? match[1] : String(new Date().getFullYear());
  }
  function formatWaybillNumber(year, sequence) {
    return 'ПЛ-' + year + '-' + String(sequence).padStart(6, '0');
  }
  function nextWaybillNumber(date) {
    var year = waybillYear(date);
    var counters = state.waybillCounters && typeof state.waybillCounters === 'object' ? state.waybillCounters : {};
    var max = Number(counters[year]) || 0;
    state.waybills.forEach(function (w) {
      var match = String(w.number || '').match(/^ПЛ-(\d{4})-(\d{6,})$/i);
      if (match && match[1] === year) max = Math.max(max, Number(match[2]) || 0);
    });
    max += 1;
    counters[year] = max;
    state.waybillCounters = counters;
    return formatWaybillNumber(year, max);
  }
  function normalizeWaybillNumbers() {
    var changed = false;
    var counters = state.waybillCounters && typeof state.waybillCounters === 'object' ? Object.assign({}, state.waybillCounters) : {};
    Object.keys(counters).forEach(function (year) {
      var value = parseInt(counters[year], 10);
      if (!/^\d{4}$/.test(year) || !isFinite(value) || value < 0) delete counters[year];
      else counters[year] = value;
    });
    var used = {};
    state.waybills.forEach(function (w) {
      var match = String(w.number || '').match(/^ПЛ-(\d{4})-(\d{6,})$/i);
      if (!match || used[String(w.number).toUpperCase()]) {
        if (w.number) changed = true;
        w.number = '';
        return;
      }
      var canonicalNumber = formatWaybillNumber(match[1], Number(match[2]));
      if (w.number !== canonicalNumber) changed = true;
      w.number = canonicalNumber;
      used[w.number] = true;
      counters[match[1]] = Math.max(Number(counters[match[1]]) || 0, Number(match[2]) || 0);
    });
    state.waybills.filter(function (w) { return !w.number; }).sort(function (a, b) {
      return String(a.date || '').localeCompare(String(b.date || '')) || ((Number(a.id) || 0) - (Number(b.id) || 0));
    }).forEach(function (w) {
      var year = waybillYear(w.date);
      counters[year] = (Number(counters[year]) || 0) + 1;
      w.number = formatWaybillNumber(year, counters[year]);
      used[w.number] = true;
      changed = true;
    });
    if (JSON.stringify(counters) !== JSON.stringify(state.waybillCounters || {})) changed = true;
    state.waybillCounters = counters;
    return changed;
  }
  function mergeWaybillCounters(first, second) {
    var merged = {};
    [first, second].forEach(function (source) {
      if (!source || typeof source !== 'object') return;
      Object.keys(source).forEach(function (year) {
        var value = parseInt(source[year], 10);
        if (/^\d{4}$/.test(year) && isFinite(value) && value >= 0) merged[year] = Math.max(merged[year] || 0, value);
      });
    });
    return merged;
  }

  // ==== storage ====
  function loadFromStorage() {
    try {
      var raw=localStorage.getItem(STORAGE_KEY);
      if(!raw)return false;
      var migration=StorageModule.migratePayload(JSON.parse(raw));
      var p=migration.data;
      state.waybills=p.waybills.filter(function(w){return w&&typeof w==='object'&&!Array.isArray(w);});
      state.waybillCounters=p.waybillCounters;
      state.repairs=p.repairs.filter(function(r){return r&&typeof r==='object'&&!Array.isArray(r);});
      state.reminders=(p.reminders||[]).filter(function(r){return r&&typeof r==='object'&&!Array.isArray(r);});
      state.cars=p.cars.filter(function(c){return c&&typeof c==='object'&&c.id!=null;});
      state.models=p.models.filter(function(m){return m&&typeof m==='object'&&m.id!=null;});
      state.drivers=p.drivers.filter(function(d){return d&&typeof d==='object';});
      var dataChanged=migration.changed;
      state.cars.forEach(function(c){
        if(c.modelId==null){
          var model={id:nextEntityId(),name:'Модель не указана ('+String(c.name||'')+')',norm:c.norm!=null?c.norm:null};
          state.models.push(model);c.modelId=model.id;dataChanged=true;
        }
      });
      [state.waybills,state.repairs,state.cars,state.models,state.drivers,state.reminders].forEach(function(list){
        list.forEach(function(item){
          if(!StorageModule.isValidId(item.id)){item.id=nextEntityId();dataChanged=true;}
          else if(typeof item.id!=='number'){item.id=Number(item.id);dataChanged=true;}
        });
      });
      state.models.forEach(function(model){
        if(model.image!=null&&(!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(model.image))||String(model.image).length>200000)){model.image='';dataChanged=true;}
      });
      state.organization=p.organization;
      return dataChanged;
    } catch(e) {
      console.error('Ошибка загрузки:',e);
      showToast('Не удалось прочитать сохранённые данные. Текущие данные не перезаписаны.',true);
      return false;
    }
  }
  var storageWarningShown = false;
  var externalStorageConflict=false;
  window.addEventListener('storage',function(event){
    if(event.key===STORAGE_KEY&&event.newValue!==event.oldValue){
      externalStorageConflict=true;
      showToast('Данные изменились в другой вкладке. Перезагрузите страницу перед продолжением работы.',true);
    }
  });
  function saveToStorage() {
    if(externalStorageConflict){
      if(window.confirm('Данные учёта изменились в другой вкладке. Чтобы не перезаписать чужие изменения, нужно перезагрузить эту страницу. Перезагрузить сейчас?'))window.location.reload();
      return false;
    }
    try {
      var payload=JSON.stringify({schemaVersion:4,waybills:state.waybills,waybillCounters:state.waybillCounters,repairs:state.repairs,reminders:state.reminders,cars:state.cars,models:state.models,drivers:state.drivers,organization:state.organization});
      var approximateBytes=(STORAGE_KEY.length+payload.length)*2;
      if(approximateBytes>=3.5*1024*1024&&!storageWarningShown){storageWarningShown=true;showToast('Данных накопилось много. Скачайте резервную копию: хранилище браузера ограничено.',true);}
      else if(approximateBytes<3.2*1024*1024)storageWarningShown=false;
      localStorage.setItem(STORAGE_KEY,payload);
      return true;
    } catch (e) {
      console.error('Ошибка сохранения:', e);
      try {
        var previousRaw=localStorage.getItem(STORAGE_KEY);
        if(previousRaw){loadFromStorage();}
        else{
          state.waybills=[];state.waybillCounters={};state.repairs=[];state.reminders=[];state.cars=[];state.models=[];state.drivers=[];state.organization=createDefaultOrganization();
        }
        state.editingId=null;state.editingRepairId=null;
        renderList();renderRepairs();renderDicts();
      } catch(restoreError) { console.error('Не удалось вернуть последнее сохранённое состояние:',restoreError); }
      showToast(e&&e.name==='QuotaExceededError'?'Память браузера заполнена. Изменения отменены. Скачайте резервную копию и освободите место.':'Не удалось сохранить данные. Изменения отменены.', true);
      return false;
    }
  }

  function exportBackup(){
    var payload={format:'uchet-gsm-backup',version:4,schemaVersion:4,exportedAt:new Date().toISOString(),waybills:state.waybills,waybillCounters:state.waybillCounters,repairs:state.repairs,reminders:state.reminders,cars:state.cars,models:state.models,drivers:state.drivers,organization:state.organization};
    var blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
    var url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download='uchet-gsm-backup-'+new Date().toISOString().slice(0,10)+'.json';
    document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url);},1500);
    showToast('Резервная копия скачана');
  }
  function importBackup(){
    var input=$('backup-file'),file=input.files&&input.files[0];if(!file)return;
    var reader=new FileReader();
    reader.onload=function(){
      var p;
      try{p=JSON.parse(reader.result);}catch(e){showToast('Файл не является корректной резервной копией JSON',true);input.value='';return;}
      if(!p||!Array.isArray(p.waybills)||!Array.isArray(p.repairs)||!Array.isArray(p.cars)||!Array.isArray(p.models)||!Array.isArray(p.drivers)){
        showToast('В файле отсутствуют необходимые разделы данных',true);input.value='';return;
      }
      var backupCollections=[p.waybills,p.repairs,p.cars,p.models,p.drivers,p.reminders||[]];
      var migration;
      try{migration=StorageModule.migratePayload(p);p=migration.data;}
      catch(migrationError){showToast(migrationError.message||'Версия резервной копии не поддерживается.',true);input.value='';return;}
      backupCollections=[p.waybills,p.repairs,p.cars,p.models,p.drivers,p.reminders||[]];
      if(backupCollections.some(function(list){return list.some(function(item){return !item||typeof item!=='object'||Array.isArray(item);});})){
        showToast('Резервная копия содержит повреждённые записи. Данные не восстановлены.',true);input.value='';return;
      }
      var validDate=StorageModule.isValidDate;
      var validId=StorageModule.isValidId;
      var badWaybill=p.waybills.some(function(w){return !validId(w.id)||!validDate(w.date)||!validId(w.carId)||!validId(w.driverId)||!isFinite(parseNum(w.odoStart))||!isFinite(parseNum(w.odoEnd))||['fuelStart','fuelIssued','fuelEnd','fuelNorm'].some(function(k){return w[k]!=null&&!isFinite(parseNum(w[k]));});});
      var badRepair=p.repairs.some(function(r){return !validId(r.id)||!validDate(r.date)||!validId(r.carId)||(r.items!=null&&!Array.isArray(r.items))||(Array.isArray(r.items)&&r.items.some(function(x){return !x||typeof x!=='object'||typeof x.name!=='string'||!isFinite(parseNum(x.qty))||!isFinite(parseNum(x.price));}));});
      var badCar=p.cars.some(function(c){return !validId(c.id)||typeof c.name!=='string'||!c.name.trim();});
      var badModel=p.models.some(function(m){return !validId(m.id)||typeof m.name!=='string'||!m.name.trim()||(m.image!=null&&(!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(m.image))||String(m.image).length>200000));});
      var badDriver=p.drivers.some(function(d){return !validId(d.id)||typeof d.name!=='string'||!d.name.trim();});
      var badReminder=(p.reminders||[]).some(function(r){return !validId(r.id)||!validId(r.carId)||typeof r.title!=='string'||!r.title.trim()||(r.dueDate&&!validDate(r.dueDate))||(r.dueOdometer!=null&&!isFinite(parseNum(r.dueOdometer)));});
      var allBackupIds=backupCollections.reduce(function(out,list){list.forEach(function(item){out.push(String(item.id));});return out;},[]);
      var duplicateIds=new Set();allBackupIds.forEach(function(id){if(allBackupIds.indexOf(id)!==allBackupIds.lastIndexOf(id))duplicateIds.add(id);});
      if(badWaybill||badRepair||badCar||badModel||badDriver||badReminder||duplicateIds.size){var sections=[];if(badWaybill)sections.push('путевые листы');if(badRepair)sections.push('ремонты');if(badCar)sections.push('автомобили');if(badModel)sections.push('модели');if(badDriver)sections.push('водители');if(badReminder)sections.push('напоминания');if(duplicateIds.size)sections.push('повторяющиеся идентификаторы');showToast('Повреждены данные: '+sections.join(', ')+'. Восстановление отменено.',true);input.value='';return;}
      showConfirm('Восстановить резервную копию?','Текущие данные будут заменены. Версия формата: '+migration.fromVersion+'. Путевые листы: '+p.waybills.length+', ремонты: '+p.repairs.length+', автомобили: '+p.cars.length+', водители: '+p.drivers.length+'.','Восстановить',function(){
        state.waybillCounters=mergeWaybillCounters(state.waybillCounters,p.waybillCounters);state.waybills=p.waybills;state.waybills.forEach(function(w){if(w.status!=='printed'&&w.status!=='completed')w.status='completed';});normalizeWaybillNumbers();state.repairs=p.repairs;state.reminders=p.reminders||[];state.models=p.models;state.drivers=p.drivers;state.organization=createDefaultOrganization(p.organization);
        state.editingId=null;state.editingRepairId=null;if(!saveToStorage())return;clearForm();renderList();renderRepairs();renderDicts();showToast('Резервная копия восстановлена');
        $('screen-add').style.display='none';$('screen-add').classList.remove('form-modal-open','inline-editor-open');$('repair-editor').style.display='none';$('repair-editor').classList.remove('modal-editor-open');
      });
      input.value='';
    };
    reader.onerror=function(){showToast('Не удалось прочитать файл резервной копии',true);input.value='';};
    reader.readAsText(file);
  }

  // ==== UI helpers ====
  function showToast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.toggle('error', !!isError);
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove('show'); }, 3000);
  }

  function showConfirm(title, message, okLabel, onConfirm) {
    var overlay = $('modal-overlay');
    if(overlay.classList.contains('show')){showToast('Сначала завершите открытое подтверждение.',true);return;}
    $('modal-title').textContent = title;
    $('modal-message').textContent = message;
    var okBtn = $('modal-ok');
    var cancelBtn = $('modal-cancel');
    okBtn.textContent = okLabel || 'Подтвердить';
    overlay.classList.add('show');
    setTimeout(function () { okBtn.focus(); }, 0);

    function close() {
      overlay.classList.remove('show');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', close);
      overlay.removeEventListener('click', onOverlayClick);
      document.removeEventListener('keydown', onKey);
    }
    function onOk() { close(); onConfirm(); }
    function onOverlayClick(e) { if (e.target === overlay) close(); }
    function onKey(e) { if (e.key === 'Escape') close(); }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', onOverlayClick);
    document.addEventListener('keydown', onKey);
  }

  // ==== tabs ====
  var listEditorScrollY = null;
  function switchTab(name) {
    var editor=$('screen-add');
    if(name!=='list'&&editor&&editor.style.display!=='none'&&listEditorScrollY===null)listEditorScrollY=window.scrollY||0;
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === name);
    });
    document.querySelectorAll('.screen').forEach(function (s) {
      s.classList.toggle('active', s.id === 'screen-' + name);
    });
    if (name === 'list') { renderList(); if(listEditorScrollY!==null&&editor&&editor.style.display!=='none'){var restoreY=listEditorScrollY;listEditorScrollY=null;requestAnimationFrame(function(){window.scrollTo(0,restoreY);});} }
    if (name === 'waybill-print') renderDriverWaybillBuilder();
    if (name === 'repairs') renderRepairs();
    if (name === 'dicts') renderDicts();
    if (name === 'add') refreshFormSelects();
    if(name!=='list'||!editor||editor.style.display==='none')window.scrollTo(0, 0);
    requestAnimationFrame(function(){
});
  }

  // ==== список ====
  function normalizeJournalSearch(value) {
    return String(value || '').toLocaleLowerCase('ru')
      .replace(/[.\/-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function getWaybillDateSearchText(value) {
    var iso = String(value || '').slice(0, 10);
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return iso;
    var year = m[1], month = m[2], day = m[3];
    return [
      iso, year + ' ' + month + ' ' + day,
      day + ' ' + month + ' ' + year,
      day + ' ' + month,
      String(Number(day)) + ' ' + String(Number(month)),
      day + '.' + month + '.' + year,
      day + '.' + month
    ].join(' ');
  }
  function getFiltered() {
    var searchTerms = String(state.filters.search || '').split('+')
      .map(function(term){return normalizeJournalSearch(term);})
      .filter(Boolean);
    return state.waybills.filter(function (w) {
      if (searchTerms.length) {
        var hay = normalizeJournalSearch((w.number || '') + ' ' + (w.driver || '') + ' ' + (w.car || '') + ' ' + (w.route || '') + ' ' + getWaybillDateSearchText(w.date));
        if (!searchTerms.every(function(term){return hay.indexOf(term) !== -1;})) return false;
      }
      if (state.filters.month && String(w.date || '').slice(0, 7) !== state.filters.month) return false;
      if (state.filters.from && (w.date || '') < state.filters.from) return false;
      if (state.filters.to && (w.date || '') > state.filters.to) return false;
      return true;
    }).sort(function (a, b) {
      var da = a.date || '', db = b.date || '';
      if (da !== db) return db.localeCompare(da);
      var carOrder = String(a.car || '').localeCompare(String(b.car || ''), 'ru', { sensitivity: 'base' });
      if (carOrder) return carOrder;
      return String(b.number || '').localeCompare(String(a.number || ''));
    });
  }

  var activeRowActionMenu = null;
  function closeRowActionMenu(){
    if(activeRowActionMenu&&activeRowActionMenu.parentNode)activeRowActionMenu.parentNode.removeChild(activeRowActionMenu);
    activeRowActionMenu=null;
  }
  function openRowActionMenu(type,id,x,y){
    closeRowActionMenu();
    var menu=document.createElement('div');
    menu.className='row-action-context-menu';
    menu.setAttribute('role','menu');
    var actions=type==='waybill'
      ? [{act:'print',label:'Распечатать'},{act:'edit',label:'Изменить'},{act:'del',label:'Удалить',danger:true}]
      : [{act:'print',label:'Распечатать служебку'},{act:'edit',label:'Изменить'},{act:'delete',label:'Удалить',danger:true}];
    menu.innerHTML=actions.map(function(a){return '<button type="button" role="menuitem" data-context-act="'+a.act+'"'+(a.danger?' class="danger"':'')+'>'+a.label+'</button>';}).join('');
    menu.addEventListener('keydown',function(e){
      var items=Array.prototype.slice.call(menu.querySelectorAll('[role="menuitem"]'));
      var current=items.indexOf(document.activeElement);
      if(e.key==='ArrowDown'||e.key==='ArrowUp'||e.key==='Home'||e.key==='End'){
        e.preventDefault();
        var next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(current+1)%items.length:(current<=0?items.length-1:current-1);
        if(items[next])items[next].focus();
      }else if(e.key==='Escape'){e.preventDefault();closeRowActionMenu();}
    });
    menu.addEventListener('click',function(e){
      var button=e.target.closest('button[data-context-act]');
      if(!button)return;
      var act=button.dataset.contextAct;
      closeRowActionMenu();
      if(type==='waybill'){
        if(act==='print')printWaybill(id);
        else if(act==='edit')openEdit(id);
        else if(act==='del')confirmDelete(id);
      }else{
        if(act==='print')printRepair(id);
        else if(act==='edit')openRepairEditor(id);
        else if(act==='delete')showConfirm('Удалить запись?','Удалить запись о ремонте?','Удалить',function(){state.repairs=state.repairs.filter(function(r){return String(r.id)!==String(id);});if(!saveToStorage())return;renderRepairs();});
      }
    });
    document.documentElement.appendChild(menu);
    activeRowActionMenu=menu;
    var left=Math.min(x,window.innerWidth-menu.offsetWidth-8);
    var top=Math.min(y,window.innerHeight-menu.offsetHeight-8);
    menu.style.left=Math.max(8,left)+'px';
    menu.style.top=Math.max(8,top)+'px';
    var firstMenuItem=menu.querySelector('[role="menuitem"]');if(firstMenuItem)firstMenuItem.focus();
  }
  document.addEventListener('click',function(e){
    if(e.target.closest('.row-action-context-menu, tr[data-waybill-id], tr[data-repair-id]'))return;
    closeRowActionMenu();
  });
  document.addEventListener('keydown',function(e){if(e.key==='Escape')closeRowActionMenu();});


  function renderList() {
    var rows = getFiltered();
    var empty = $('list-empty');
    var wrap = $('list-table-wrap');

    if (rows.length === 0) {
      empty.style.display = 'block';
      wrap.style.display = 'none';
      var hasAny = state.waybills.length > 0;
      empty.innerHTML = hasAny
        ? '<p style="font-size:20px;">Ничего не найдено по фильтру.</p><p>Попробуйте изменить условия поиска или период.</p>'
        : '<p style="font-size:20px;">Пока нет ни одного путевого листа.</p><p>Нажмите «Новая запись», чтобы создать первый.</p><button class="btn-primary big" onclick="document.getElementById(\'btn-add-list\').click()">+ Добавить путевой лист</button>';
      return;
    }
    empty.style.display = 'none';
    wrap.style.display = 'block';

    var html = '';
    var petrolMap = petrolByWaybill(state.waybills);
    var lastDateKey = null;
    var dateGroupIndex = -1;
    rows.forEach(function (w) {
      var dateKey = String(w.date || '');
      if (dateKey !== lastDateKey) {
        dateGroupIndex++;
        lastDateKey = dateKey;
      }
      var dateShadeClass = 'date-shade-' + (dateGroupIndex % 2);
      var c = calc(w);
      var cls = c.fuelDiff > 0.01 ? 'diff-over' : (c.fuelDiff < -0.01 ? 'diff-under' : 'diff-ok');
      var sign = c.fuelDiff > 0.01 ? '+' : (c.fuelDiff < -0.01 ? '−' : '');
      html += '<tr tabindex="0" aria-label="Действия для путевого листа № ' + esc(w.number || '') + '" class="' + dateShadeClass + '" data-waybill-id="' + w.id + '">' +
        '<td>' + esc(fmtDate(w.date)) + '</td>' +
        '<td>' + esc(w.number || '') + '</td>' +
        '<td>' + esc(w.driver) + '</td>' +
        '<td><span class="waybill-car-cell">' + carThumbnailHtml(w.carId) + '<span>' + esc(w.car) + '</span></span></td>' +
        '<td class="journal-truncate" data-instant-tooltip="' + esc(w.route || '') + '">' + esc(w.route || '') + '</td>' +
        '<td>' + fmtNum(w.odoStart) + '</td>' +
        '<td>' + fmtNum(w.odoEnd) + '</td>' +
        '<td>' + fmtNum(c.distance) + '</td>' +
        '<td>' + fmtNum(w.fuelStart) + '</td>' +
        '<td>' + fmtNum(w.fuelIssued) + '</td>' +
        '<td>' + fmtNum(w.fuelEnd) + '</td>' +
        '<td>' + fmtNum(c.fuelFact) + '</td>' +
        '<td>' + fmtNum(w.fuelNorm) + '</td>' +
        '<td>' + fmtNum(c.fuelNormTotal) + '</td>' +
        '<td class="' + cls + '">' + sign + fmtNum(Math.abs(c.fuelDiff)) + '</td>' +
        '<td>' + fmtNum(petrolMap[w.id] || 0) + '</td>' +
        '<td class="journal-truncate" data-instant-tooltip="' + esc(w.note || '') + '">' + esc(w.note || '') + '</td>' +
        '<td><span class="waybill-status '+(w.status==='printed'?'is-draft':'is-complete')+'">'+waybillStatusLabel(w.status)+'</span></td>' +
      '</tr>';
    });
    $('list-body').innerHTML = html;
    $('list-body').onclick = function(e){
      var row=e.target.closest('tr[data-waybill-id]');
      if(!row||e.target.closest('button,a,input,select,textarea,label'))return;
      openRowActionMenu('waybill',parseInt(row.dataset.waybillId,10),e.clientX,e.clientY);
    };
    $('list-body').onkeydown=function(e){
      if(e.key!=='Enter'&&e.key!==' ')return;
      var row=e.target.closest('tr[data-waybill-id]');if(!row)return;
      e.preventDefault();var rect=row.getBoundingClientRect();
      openRowActionMenu('waybill',parseInt(row.dataset.waybillId,10),rect.left+Math.min(180,rect.width/2),rect.top+Math.min(24,rect.height/2));
    };
  }


  function printWaybill(id) {
    var w = state.waybills.find(function(x){ return String(x.id) === String(id); });
    if (!w) { showToast('Путевой лист не найден', true); return; }
    var car = state.cars.find(function(x){return String(x.id)===String(w.carId);});
    var model = car ? state.models.find(function(x){return String(x.id)===String(car.modelId);}) : null;
    var modelName = w.modelName || (model ? model.name : '');
    var driver = state.drivers.find(function(x){return String(x.id)===String(w.driverId);});
    var driverName = w.driver || (driver ? driver.name : '');
    var c = calc(w);
    var petrol = petrolByWaybill(state.waybills)[w.id] || 0;
    var dateParts = String(w.date || '').split('-');
    var dateRu = dateParts.length===3 ? dateParts[2]+'.'+dateParts[1]+'.'+dateParts[0] : '';
    var org=w.organizationSnapshot||state.organization||{};
    var routeMarker = org.routeDefault || '';
    var routeText = w.route ? (routeMarker ? esc(routeMarker) + '<br>' : '') + esc(w.route) : esc(routeMarker);
    var doc='<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>Путевой лист № ' + esc(w.number || '') + '</title><style>' +
      '@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}html,body{margin:0;padding:0;color:#111;font:11px Arial,sans-serif}.waybill-sheet{width:277mm;min-height:0;margin:0 auto}.heading-row{display:grid;grid-template-columns:1fr auto 1fr;align-items:baseline;gap:2mm;margin-bottom:7mm}h1{text-align:center;font-size:15px;margin:0 0 1mm;white-space:nowrap;grid-column:2}.validity{font-size:9px;margin:0;white-space:nowrap;grid-column:3;justify-self:end}table{width:100%;border:0.7px solid #777;border-collapse:collapse;table-layout:fixed;margin-bottom:2.5mm}td,th{border:0.45px solid #aaa;padding:2px 3px;vertical-align:middle;overflow-wrap:anywhere}th{text-align:center;font-weight:700}.head-grid td{height:19mm;line-height:1.2;font-size:10.5px}.trip-table th{height:9mm;font-size:9.5px;line-height:1.15}.trip-table td{text-align:center;font-size:10px}.column-numbers td{height:4mm;font-size:9px}.writing-area td{height:68mm;vertical-align:top;padding-top:2mm}.route-cell{vertical-align:top;padding-top:2mm;font-size:10px}.fuel-table{width:62%;margin:2mm 0 0}.fuel-table th{font-size:9.5px;height:7mm;line-height:1.15;padding:2px}.fuel-table td{height:6mm;font-size:10px;text-align:center}.signatures{width:62%;display:grid;grid-template-columns:.7fr 1.15fr 1.15fr;gap:10mm;margin-top:4mm;align-items:end;font-size:10px;transform:translateY(5mm)}.signatures div{min-height:11mm}.signatures span{display:block;margin-top:4mm}.signatures small{display:block;text-align:center;font-size:8.5px}.signatures div:first-child{align-self:end}@media screen{body{padding:10px;background:#eee}.waybill-sheet{background:#fff;margin:0 auto 10px;box-shadow:0 1px 8px #bbb;padding:4mm}}@media print{html,body{width:100%;margin:0;padding:0}.waybill-sheet{width:100%;min-height:0;padding:0}}' +
      '</style></head><body><section class="waybill-sheet">' +
      '<div class="heading-row"><h1>Путевой лист № ' + esc(w.number || '') + ' <span>от «' + esc(dateParts.length===3?dateParts[2]:'____') + '» ' + esc(dateParts.length===3?new Date(Number(dateParts[0]),Number(dateParts[1])-1,1).toLocaleString('ru-RU',{month:'long'}):'__________') + ' ' + esc(dateParts.length===3?dateParts[0]:'20____') + ' г.</span></h1><div class="validity">Дата путевого листа: ' + esc(dateRu) + '</div></div>' +
      '<table class="head-grid"><colgroup><col style="width:45%"><col style="width:27.5%"><col style="width:27.5%"></colgroup><tr><td><b>Сведения о собственнике транспортного средства</b><br>Наименование: '+esc(org.name||'')+'<br>ОГРН '+esc(org.ogrn||'')+'<br>ИНН/КПП '+esc(org.inn||'')+'/'+esc(org.kpp||'')+'<br>Юридический адрес: '+esc(org.legalAddress||'')+'<br>Фактический адрес: '+esc(org.actualAddress||'')+'<br>Телефон: '+esc(org.phone||'')+'<br>Эл. почта: '+esc(org.email||'')+'</td><td><b>Сведения о транспортном средстве</b><br>Тип: Легковой / Грузовой<br>Модель: ' + esc(modelName) + '<br>Государственный регистрационный знак: ' + esc(w.car || (car?car.name:'')) + '</td><td><b>Сведения о водителе</b><br>' + esc(driverName) + '<br>Табельный номер: ' + esc(driver&&driver.personnelNumber?driver.personnelNumber:'__________________') + '<br>Номер водительского удостоверения: ' + esc(driver&&driver.licenseNumber?driver.licenseNumber:'__________________') + '</td></tr></table>' +
      '<table class="trip-table"><colgroup><col style="width:8%"><col style="width:8%"><col style="width:12%"><col style="width:11%"><col style="width:11%"><col style="width:25%"><col style="width:8%"><col style="width:8%"><col style="width:9%"></colgroup>' +
      '<tr><th colspan="2">Дата, время</th><th rowspan="2">Сведения о медицинском осмотре (дата, время, подпись и ФИО медработника)</th><th colspan="2">Сведения о проведении осмотра ТС (дата, время, подпись и ФИО механика)</th><th>Маршрут движения</th><th colspan="2">Показания одометра, км</th><th rowspan="2">Пробег, км</th></tr>' +
      '<tr><th>Выезда</th><th>Возвращения</th><th>Предрейсовый контроль</th><th>Послерейсовый осмотр</th><th>Наименование организации, адрес</th><th>Выезд</th><th>Возвращение</th></tr>' +
      '<tr class="column-numbers"><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td><td>6</td><td>7</td><td>8</td><td></td></tr>' +
      '<tr class="writing-area"><td>' + esc(dateRu) + '</td><td>' + esc(dateRu) + '</td><td></td><td></td><td></td><td class="route-cell">' + routeText + '</td><td>' + fmtNum(w.odoStart) + '</td><td>' + fmtNum(w.odoEnd) + '</td><td>' + fmtNum(c.distance) + '</td></tr></table>' +
      '<table class="fuel-table"><tr><th colspan="7">Движение горючего, л</th></tr><tr><th>Марка горючего</th><th>Получено</th><th>Остаток при выезде</th><th>Остаток при возвращении</th><th>Расход фактический</th><th>Расход по норме (' + fmtNum(w.fuelNorm) + ' л/100 км)</th><th>Экономия (+) / перерасход (-)</th></tr>' +
      '<tr><td>Бензин</td><td>' + fmtNum(petrol) + '</td><td></td><td></td><td></td><td></td><td></td></tr>' +
      '<tr><td>Газ</td><td>' + fmtNum(w.fuelIssued) + '</td><td>' + fmtNum(w.fuelStart) + '</td><td>' + fmtNum(w.fuelEnd) + '</td><td>' + fmtNum(c.fuelFact) + '</td><td>' + fmtNum(c.fuelNormTotal) + '</td><td>' + fmtNum(c.fuelNormTotal-c.fuelFact) + '</td></tr></table>' +
      (w.note ? '<p class="waybill-note" style="margin:2mm 0;font-size:9px;"><b>Примечание:</b> ' + esc(w.note) + '</p>' : '') +
      '<div class="signatures"><div>М.П.</div><div>Сдал водитель<br><span>________________________</span><small>подпись&nbsp;&nbsp;&nbsp;&nbsp; Ф.И.О.</small></div><div>Проверил бухгалтер<br><span>________________________</span><small>подпись&nbsp;&nbsp;&nbsp;&nbsp; Ф.И.О.</small></div></div>' +
      '</section></body></html>';
    printHtmlInFrame(doc);
  }

  function confirmDelete(id) {
    var w = state.waybills.find(function (x) { return x.id === id; });
    if (!w) return;
    showConfirm(
      'Удалить путевой лист?',
      'Путевой лист ' + (w.number || '') + ' от ' + fmtDate(w.date) + ' (' + (w.driver || '') + ', ' + (w.car || '') + ') будет удалён без возможности восстановления.',
      'Удалить',
      function () {
        state.waybills = state.waybills.filter(function (x) { return x.id !== id; });
        if(!saveToStorage())return;
        renderList();
        showToast('Запись удалена');
      }
    );
  }

  // ==== форма ====
  function refreshFormSelects() {
    var carSel = $('f-car');
    var drvSel = $('f-driver');
    var curCar = carSel.value;
    var curDrv = drvSel.value;

    var carHtml = '<option value="">— выберите автомобиль —</option>';
    state.cars.forEach(function (c) {
      carHtml += '<option value="' + c.id + '">' + esc(c.name) + '</option>';
    });
    carSel.innerHTML = carHtml;

    var drvHtml = '<option value="">— выберите водителя —</option>';
    state.drivers.forEach(function (d) {
      drvHtml += '<option value="' + d.id + '">' + esc(d.name) + '</option>';
    });
    drvSel.innerHTML = drvHtml;

    if (curCar) carSel.value = curCar;
    if (curDrv) drvSel.value = curDrv;
  }

  function previousFuelBalance(carId, date, excludeId) {
    var previous = state.waybills.filter(function(w) {
      if (String(w.carId) !== String(carId) || w.id === excludeId || !w.date || !date) return false;
      return w.date < date || (w.date === date && (excludeId == null || (w.id || 0) < excludeId));
    }).sort(function(a, b) {
      return (b.date || '').localeCompare(a.date || '') || ((b.id || 0) - (a.id || 0));
    })[0];
    return previous && previous.fuelEnd != null && !isNaN(Number(previous.fuelEnd))
      ? Number(previous.fuelEnd) : null;
  }

  function suggestFuelStart() {
    if (state.editingId != null) return;
    var carId = $('f-car').value;
    var date = $('f-date').value;
    if (!carId || !date) return;
    var balance = previousFuelBalance(carId, date, null);
    $('f-fuelStart').value = balance == null ? '' : fmtNum(balance);
    updateCalc();
  }

  function fillForm(w) {
    $('f-date').value = w.date || '';
    $('f-odoStart').value = w.odoStart != null ? w.odoStart : '';
    $('f-odoEnd').value = w.odoEnd != null ? w.odoEnd : '';
    $('f-fuelStart').value = w.fuelStart != null ? w.fuelStart : '';
    $('f-fuelIssued').value = w.fuelIssued != null ? w.fuelIssued : '';
    $('f-fuelEnd').value = w.fuelEnd != null ? w.fuelEnd : '';
    $('f-fuelNorm').value = w.fuelNorm != null ? w.fuelNorm : '10';
    $('f-route').value = w.route || '';
    $('f-note').value = w.note || '';
    refreshFormSelects();
    if (w.carId) $('f-car').value = String(w.carId);
    if (w.driverId) $('f-driver').value = String(w.driverId);
    updateCalc();
    clearErrors();
  }

  var waybillFormSnapshot = '';
  var repairFormSnapshot = '';
  function waybillFormValues(){return JSON.stringify(['f-date','f-car','f-driver','f-odoStart','f-odoEnd','f-fuelStart','f-fuelIssued','f-fuelEnd','f-fuelNorm','f-route','f-note'].map(function(id){var el=$(id);return el?el.value:'';}));}
  function repairFormValues(){var values=['repair-date','repair-car','repair-status','repair-description','repair-note'].map(function(id){var el=$(id);return el?el.value:'';});$('repair-items').querySelectorAll('tr').forEach(function(tr){values.push(tr.querySelector('[data-ri-name]').value,tr.querySelector('[data-ri-qty]').value,tr.querySelector('[data-ri-price]').value);});return JSON.stringify(values);}
  function confirmEditorClose(kind){var changed=kind==='waybill'?waybillFormSnapshot!==waybillFormValues():repairFormSnapshot!==repairFormValues();if(changed&&!window.confirm('Есть несохранённые изменения. Закрыть форму без сохранения?'))return false;return true;}

  function clearForm() {
    $('f-date').value = todayISO();
    $('f-odoStart').value = '';
    $('f-odoEnd').value = '';
    $('f-fuelStart').value = '';
    $('f-fuelIssued').value = '';
    $('f-fuelEnd').value = '';
    $('f-fuelNorm').value = '10';
    $('f-route').value = '';
    $('f-note').value = '';
    refreshFormSelects();
    $('f-car').value = '';
    $('f-driver').value = '';
    updateCalc();
    clearErrors();
  }

  function clearErrors() {
    document.querySelectorAll('.field').forEach(function (f) { f.classList.remove('has-error'); });
    document.querySelectorAll('.field-error').forEach(function (e) { e.textContent = ''; });
  }

  function setError(fieldId, errId, msg) {
    var f = $(fieldId).closest('.field');
    if (f) f.classList.add('has-error');
    $(errId).textContent = msg;
  }

  function updateCalc() {
    var w = {
      odoStart: num($('f-odoStart').value),
      odoEnd: num($('f-odoEnd').value),
      fuelStart: num($('f-fuelStart').value),
      fuelIssued: num($('f-fuelIssued').value),
      fuelEnd: num($('f-fuelEnd').value),
      fuelNorm: num($('f-fuelNorm').value)
    };
    var c = calc(w);
    var formCarId = $('f-car').value;
    var formDate = $('f-date').value;
    var draftId = state.editingId != null ? state.editingId : nextId();
    var petrolRows = state.waybills.filter(function(row) {
      return state.editingId == null || String(row.id) !== String(state.editingId);
    });
    if (formCarId && formDate) petrolRows.push({id:draftId,carId:formCarId,date:formDate});
    var petrolAmount = formCarId && formDate ? (petrolByWaybill(petrolRows)[draftId] || 0) : 0;
    var petrolEl = $('calc-petrol');
    if (petrolEl) petrolEl.textContent = fmtNum(petrolAmount) + ' л';
    $('calc-distance').textContent = fmtNum(c.distance) + ' км';
    $('calc-fact').textContent = fmtNum(c.fuelFact) + ' л';
    $('calc-norm').textContent = fmtNum(c.fuelNormTotal) + ' л';
    var diffEl = $('calc-diff');
    var sign = c.fuelDiff > 0.01 ? '+' : (c.fuelDiff < -0.01 ? '−' : '');
    var word = c.fuelDiff > 0.01 ? ' перерасход' : (c.fuelDiff < -0.01 ? ' экономия' : '');
    diffEl.textContent = sign + fmtNum(Math.abs(c.fuelDiff)) + ' л' + word;
    diffEl.classList.remove('over', 'under');
    if (c.fuelDiff > 0.01) diffEl.classList.add('over');
    else if (c.fuelDiff < -0.01) diffEl.classList.add('under');
  }

  function openEdit(id) {
    var w = state.waybills.find(function (x) { return x.id === id; });
    if (!w) return;
    state.editingId = id;
    $('form-title').textContent = 'Редактирование путевого листа № ' + (w.number || 'без номера');
    fillForm(w);
    waybillFormSnapshot=waybillFormValues();
    var editor = $('screen-add');
    editor.style.display = 'flex';
    editor.classList.add('form-modal-open');
    switchTab('list');
    editor.classList.add('form-modal-open');
    setTimeout(function(){ $('f-date').focus(); }, 30);
  }

  function waybillWarnings(carId, date, odoStart, odoEnd, fuelStart, fuelIssued, fuelEnd, fuelNorm) {
    var sameCar = state.waybills.filter(function(w) {
      return String(w.carId) === String(carId) && String(w.id) !== String(state.editingId);
    });
    var warnings = [];
    sameCar.forEach(function(w) {
      var oldStart = Number(w.odoStart), oldEnd = Number(w.odoEnd);
      if (w.date === date) {
        warnings.push('На эту машину уже есть путевой лист за ' + fmtDate(date) + ' (' + w.driver + ').');
      }
      if (isFinite(oldStart) && isFinite(oldEnd)) {
        if (Math.abs(odoStart-oldStart)<0.001 && Math.abs(odoEnd-oldEnd)<0.001) {
          warnings.push('Повторяются показания одометра ' + fmtNum(odoStart) + '–' + fmtNum(odoEnd) + ' км (лист от ' + fmtDate(w.date) + ').');
        } else if (w.date < date && odoStart < oldEnd - 0.001) {
          warnings.push('Начальный одометр (' + fmtNum(odoStart) + ' км) меньше конечного показания предыдущего путевого листа (' + fmtNum(oldEnd) + ' км от ' + fmtDate(w.date) + ').');
        } else if (w.date > date && odoEnd > oldStart + 0.001) {
          warnings.push('Пробег пересекается с более поздним путевым листом от ' + fmtDate(w.date) + ': его начальное показание ' + fmtNum(oldStart) + ' км.');
        } else if (w.date !== date && odoStart < oldEnd - 0.001 && odoEnd > oldStart + 0.001) {
          warnings.push('Диапазон одометра пересекается с путевым листом от ' + fmtDate(w.date) + ' (' + fmtNum(oldStart) + '–' + fmtNum(oldEnd) + ' км).');
        }
      }
    });
    var distance = odoEnd - odoStart;
    var fuelFact = fuelStart + fuelIssued - fuelEnd;
    var fuelNormTotal = distance * fuelNorm / 100;
    var fuelDiff = fuelFact - fuelNormTotal;
    if (distance > 0 && fuelNormTotal > 0 &&
        Math.abs(fuelDiff) > 2 && Math.abs(fuelDiff) / fuelNormTotal > 0.2) {
      var direction = fuelDiff > 0 ? 'выше' : 'ниже';
      warnings.push('Расход газа ' + fmtNum(fuelFact) + ' л, по норме ' + fmtNum(fuelNormTotal) +
        ' л: отклонение ' + fmtNum(Math.abs(fuelDiff)) + ' л (' + direction + ' нормы более чем на 20%). Проверьте показания и остатки топлива.');
    }
    return warnings.filter(function(v,i,a){return a.indexOf(v)===i;});
  }

  function saveForm(skipWarnings) {
    clearErrors();
    var date = $('f-date').value;
    var carId = $('f-car').value;
    var driverId = $('f-driver').value;
    var odoStartRaw = $('f-odoStart').value;
    var odoEndRaw = $('f-odoEnd').value;
    var ok = true;

    if (!date) { setError('f-date', 'err-date', 'Укажите дату'); ok = false; }
    if (!driverId) { setError('f-driver', 'err-driver', 'Выберите водителя'); ok = false; }
    if (!carId) { setError('f-car', 'err-car', 'Выберите автомобиль'); ok = false; }

    var odoStart = parseNum(odoStartRaw);
    var odoEnd = parseNum(odoEndRaw);
    if (isNaN(odoStart)) { setError('f-odoStart', 'err-odoStart', 'Введите число'); ok = false; }
    if (isNaN(odoEnd)) { setError('f-odoEnd', 'err-odoEnd', 'Введите число'); ok = false; }
    if (!isNaN(odoStart) && !isNaN(odoEnd) && odoEnd < odoStart) {
      setError('f-odoEnd', 'err-odoEnd', 'Конечный пробег не может быть меньше начального');
      ok = false;
    }

    var fuelStart = parseNum($('f-fuelStart').value);
    var fuelIssued = parseNum($('f-fuelIssued').value);
    var fuelEnd = parseNum($('f-fuelEnd').value);
    if (isNaN(fuelStart)) { setError('f-fuelStart', 'err-fuelStart', 'Укажите фактический остаток при выезде'); ok = false; }
    if (isNaN(fuelIssued)) { setError('f-fuelIssued', 'err-fuelIssued', 'Укажите выданное количество (если не выдавали — 0)'); ok = false; }
    if (isNaN(fuelEnd)) { setError('f-fuelEnd', 'err-fuelEnd', 'Укажите фактический остаток при возврате'); ok = false; }
    if (!isNaN(fuelStart) && fuelStart < 0) { setError('f-fuelStart', 'err-fuelStart', 'Остаток газа не может быть отрицательным'); ok = false; }
    if (!isNaN(fuelIssued) && fuelIssued < 0) { setError('f-fuelIssued', 'err-fuelIssued', 'Выданное количество газа не может быть отрицательным'); ok = false; }
    if (!isNaN(fuelEnd) && fuelEnd < 0) { setError('f-fuelEnd', 'err-fuelEnd', 'Остаток газа не может быть отрицательным'); ok = false; }
    if (!isNaN(fuelStart) && !isNaN(fuelIssued) && !isNaN(fuelEnd) && fuelEnd > fuelStart + fuelIssued) {
      setError('f-fuelEnd', 'err-fuelEnd', 'Остаток при возврате не может быть больше остатка при выезде плюс выданный газ'); ok = false;
    }
    if (!ok) return;

    var fuelNorm = parseNum($('f-fuelNorm').value);
    if (!isFinite(fuelNorm) || fuelNorm <= 0) { setError('f-fuelNorm','err-fuelNorm','Норма расхода должна быть числом больше нуля'); ok=false; }
    if (!ok) return;

    if (!skipWarnings) {
      var warnings = waybillWarnings(carId, date, odoStart, odoEnd, fuelStart, fuelIssued, fuelEnd, fuelNorm);
      if (warnings.length) {
        showConfirm('Проверьте путевой лист', warnings.join('\n\n') + '\n\nВсё равно сохранить запись?', 'Сохранить всё равно', function(){ saveForm(true); });
        return;
      }
    }

    var car = state.cars.find(function (c) { return String(c.id) === String(carId); });
    var driver = state.drivers.find(function (d) { return String(d.id) === String(driverId); });
    var model = car ? state.models.find(function(m){return String(m.id)===String(car.modelId);}) : null;

    var previousRecord=state.editingId!=null?state.waybills.find(function(x){return String(x.id)===String(state.editingId);}):null;
    var rec = {
      id: state.editingId != null ? state.editingId : nextId(),
      number: (state.waybills.find(function (x) { return String(x.id) === String(state.editingId); }) || {}).number || nextWaybillNumber(date),
      date: date,
      carId: parseInt(carId, 10),
      car: car ? car.name : '',
      driverId: parseInt(driverId, 10),
      driver: driver ? driver.name : '',
      modelName: previousRecord&&previousRecord.modelName ? previousRecord.modelName : (model?model.name:''),
      odoStart: odoStart,
      odoEnd: odoEnd,
      fuelStart: fuelStart,
      fuelIssued: fuelIssued,
      fuelEnd: fuelEnd,
      fuelNorm: fuelNorm,
      route: $('f-route').value.trim(),
      note: $('f-note').value.trim(),
      status: 'completed',
      organizationSnapshot: previousRecord&&previousRecord.organizationSnapshot ? previousRecord.organizationSnapshot : JSON.parse(JSON.stringify(state.organization))
    };
    if (state.editingId != null) {
      var idx = state.waybills.findIndex(function (x) { return x.id === state.editingId; });
      if (idx >= 0) state.waybills[idx] = rec;
      else state.waybills.push(rec);
    } else {
      state.waybills.push(rec);
    }
    if(!saveToStorage())return;
    waybillFormSnapshot='';
    state.editingId = null;
    showToast('Путевой лист ' + rec.number + ' сохранён');
    $('screen-add').classList.remove('inline-editor-open','form-modal-open');
    $('screen-add').style.display = 'none';
    switchTab('list');
  }

  function nextId() { return nextEntityId(); }

  // ==== справочники ====

  // ==== Печать пустых путевых листов по водителю и автомобилям ====
  function updateWaybillPrintCopies() {
    var box=$('blank-waybill-cars'),field=$('blank-waybill-copy-count');
    if(!box||!field)return;
    var selected=box.querySelectorAll('input[type="checkbox"]:checked').length;
    field.disabled=selected>1;
    field.title=selected>1?'При выборе нескольких автомобилей печатается по одному экземпляру на каждый автомобиль':'Количество экземпляров для одного выбранного автомобиля';
  }
  function updateWaybillCarSelectionCount() {
    var box=$('blank-waybill-cars'),count=$('blank-waybill-car-count');
    if(!box||!count)return;
    var visible=Array.prototype.slice.call(box.querySelectorAll('tr[data-car-row]')).filter(function(row){return row.style.display!=='none';});
    var selected=box.querySelectorAll('input[type="checkbox"]:checked').length;
    var total=state.cars.length;
    count.textContent='Выбрано: '+selected+' · показано: '+visible.length+' из '+total;
    updateWaybillPrintCopies();
  }

  function filterWaybillCars() {
    var box=$('blank-waybill-cars'),field=$('blank-waybill-car-search');
    if(!box||!field)return;
    var query=field.value.toLocaleLowerCase('ru').trim();
    box.querySelectorAll('tr[data-car-row]').forEach(function(row){
      row.style.display=!query||row.dataset.search.indexOf(query)>=0?'':'none';
    });
    updateWaybillCarSelectionCount();
  }

  function renderDriverWaybillBuilder() {
    var driverSelect=$('blank-waybill-driver'),carsBox=$('blank-waybill-cars');
    if(!driverSelect||!carsBox)return;
    var selectedDriver=driverSelect.value;
    driverSelect.innerHTML='<option value="">— выберите водителя —</option>'+state.drivers.slice().sort(function(a,b){
      return (a.name||'').localeCompare(b.name||'','ru',{sensitivity:'base'});
    }).map(function(d){return '<option value="'+d.id+'">'+esc(d.name)+'</option>';}).join('');
    driverSelect.value=selectedDriver;
    var selectedCars=Array.prototype.slice.call(carsBox.querySelectorAll('input:checked')).map(function(x){return String(x.value);});
    var sortedCars=state.cars.slice().sort(function(a,b){
      var an=String(a.name||''),bn=String(b.name||'');
      var ad=(an.match(/\\d+/g)||[]).join(''),bd=(bn.match(/\\d+/g)||[]).join('');
      return ad.localeCompare(bd,'ru',{numeric:true})||an.localeCompare(bn,'ru',{numeric:true,sensitivity:'base'});
    });
    carsBox.innerHTML=sortedCars.length?'<table class="driver-waybill-table"><thead><tr><th class="select-col">✓</th><th>Автомобиль</th><th>Модель</th><th>Закреплённый водитель</th></tr></thead><tbody>'+sortedCars.map(function(c){
      var model=state.models.find(function(m){return String(m.id)===String(c.modelId);});
      var assignedDriver=state.drivers.find(function(d){return String(d.id)===String(c.driverId);});
      var assigned=selectedDriver&&String(c.driverId)===String(selectedDriver);
      var checked=selectedCars.length?selectedCars.indexOf(String(c.id))>=0:!!assigned;
      var search=(String(c.name||'')+' '+String(model?model.name:'')+' '+String(assignedDriver?assignedDriver.name:'')).toLocaleLowerCase('ru');
      return '<tr data-car-row data-car-id="'+esc(c.id)+'" data-search="'+esc(search)+'"><td class="select-col"><input type="checkbox" value="'+c.id+'"'+(checked?' checked':'')+' aria-label="Выбрать автомобиль '+esc(c.name)+'"></td><td class="car-number">'+esc(c.name)+'</td><td>'+esc(model?model.name:'Модель не указана')+'</td><td>'+esc(assignedDriver?assignedDriver.name:'—')+(assigned?'<small class="driver-waybill-car-assigned">Закреплён за выбранным водителем</small>':'')+'</td></tr>';
    }).join('')+'</tbody></table>':'<div class="driver-waybill-empty">Сначала добавьте автомобили в справочник.</div>';
    var searchField=$('blank-waybill-car-search');
    if(searchField)searchField.value='';
    driverSelect.onchange=function(){
      var id=this.value;
      carsBox.querySelectorAll('input[type="checkbox"]').forEach(function(input){
        var car=state.cars.find(function(c){return String(c.id)===String(input.value);});
        input.checked=!!(id&&car&&String(car.driverId)===String(id));
      });
      if(searchField)searchField.value='';
      filterWaybillCars();
      var assignedCount=id?state.cars.filter(function(car){return String(car.driverId)===String(id);}).length:0;
      if(id&&!assignedCount)showToast('За этим водителем автомобили не закреплены',true);
    };
    filterWaybillCars();
  }
  function printDriverWaybills() {
    var driverId = $('blank-waybill-driver').value;
    var driver = state.drivers.find(function(d){return String(d.id)===String(driverId);});
    var carIds = Array.prototype.slice.call($('blank-waybill-cars').querySelectorAll('input:checked')).map(function(x){return String(x.value);});
    var cars = state.cars.filter(function(c){return carIds.indexOf(String(c.id))>=0;});
    var from = $('blank-waybill-from').value, to = $('blank-waybill-to').value;
    var copyField=$('blank-waybill-copy-count');
    var copyCount=cars.length===1?Math.floor(Number(copyField&&copyField.value)||1):1;
    if (!driver) { showToast('Выберите водителя', true); return; }
    if (!cars.length) { showToast('Отметьте хотя бы один автомобиль', true); return; }
    if (from && to && from > to) { showToast('Дата начала срока действия позже даты окончания', true); return; }
    if(cars.length===1&&(!Number.isInteger(Number(copyField.value))||copyCount<1||copyCount>100)){showToast('Укажите количество экземпляров от 1 до 100',true);return;}
    function dateRu(value) { if (!value) return '____.__.____'; var p=value.split('-'); return p[2]+'.'+p[1]+'.'+p[0]; }
    var printDate=new Date(),today=printDate.getFullYear()+'-'+String(printDate.getMonth()+1).padStart(2,'0')+'-'+String(printDate.getDate()).padStart(2,'0');
    var printItems=[];
    var sequenceYear='2027'; // Временный режим печати бланков на 2027 год.
    var sequenceMax=Number(state.waybillCounters&&state.waybillCounters[sequenceYear])||0;
    state.waybills.forEach(function(w){
      var match=String(w.number||'').match(/^ПЛ-(\d{4})-(\d{6,})$/i);
      if(match&&match[1]===sequenceYear)sequenceMax=Math.max(sequenceMax,Number(match[2])||0);
    });
    cars.forEach(function(car){
      var model=state.models.find(function(m){return String(m.id)===String(car.modelId);});
      var quantity=cars.length===1?copyCount:1;
      for(var i=0;i<quantity;i++){
        sequenceMax++;
        printItems.push({car:car,number:formatWaybillNumber(sequenceYear,sequenceMax)});
      }
    });
    function sheet(item) {
      var car=item.car;
      var model=state.models.find(function(m){return String(m.id)===String(car.modelId);});
      return '<section class="waybill-sheet">' +
        '<div class="heading-row"><h1>Путевой лист № ' + esc(item.number) + ' <span>от «____» __________ 20____ г.</span></h1>' +
        '<div class="validity">Срок действия: с ' + dateRu(from) + ' по ' + dateRu(to) + '</div></div>' +
        '<table class="head-grid"><colgroup><col style="width:45%"><col style="width:27.5%"><col style="width:27.5%"></colgroup><tr><td><b>Сведения о собственнике транспортного средства</b><br>Наименование: '+esc((state.organization||{}).name||'')+'<br>ОГРН '+esc((state.organization||{}).ogrn||'')+'<br>ИНН/КПП '+esc((state.organization||{}).inn||'')+'/'+esc((state.organization||{}).kpp||'')+'<br>Юридический адрес: '+esc((state.organization||{}).legalAddress||'')+'<br>Фактический адрес: '+esc((state.organization||{}).actualAddress||'')+'<br>Телефон: '+esc((state.organization||{}).phone||'')+'<br>Эл. почта: '+esc((state.organization||{}).email||'')+'</td><td><b>Сведения о транспортном средстве</b><br>Тип: Легковой / Грузовой<br>Модель: ' + esc(model ? model.name : '') + '<br>Государственный регистрационный знак: ' + esc(car.name) + '</td><td><b>Сведения о водителе</b><br>' + esc(driver.name) + '<br>Табельный номер: ' + esc(driver.personnelNumber || '__________________') + '<br>Номер водительского удостоверения: ' + esc(driver.licenseNumber || '__________________') + '</td></tr></table>' +
        '<table class="trip-table"><colgroup><col style="width:8%"><col style="width:8%"><col style="width:12%"><col style="width:11%"><col style="width:11%"><col style="width:25%"><col style="width:8%"><col style="width:8%"><col style="width:9%"></colgroup>' +
        '<tr><th colspan="2">Дата, время</th><th rowspan="2">Сведения о медицинском осмотре (дата, время, подпись и ФИО медработника)</th><th colspan="2">Сведения о проведении осмотра ТС (дата, время, подпись и ФИО механика)</th><th>Маршрут движения</th><th colspan="2">Показания одометра, км</th><th rowspan="2">Пробег, км</th></tr>' +
        '<tr><th>Выезда</th><th>Возвращения</th><th>Предрейсовый контроль</th><th>Послерейсовый осмотр</th><th>Наименование организации, адрес</th><th>Выезд</th><th>Возвращение</th></tr>' +
        '<tr class="column-numbers"><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td><td>6</td><td>7</td><td>8</td><td></td></tr>' +
        '<tr class="writing-area"><td></td><td></td><td></td><td></td><td></td><td class="route-cell">'+esc((state.organization||{}).routeDefault||'')+'</td><td></td><td></td><td></td></tr></table>' +
        '<table class="fuel-table"><tr><th colspan="7">Движение горючего, л</th></tr><tr><th>Марка горючего</th><th>Получено</th><th>Остаток при выезде</th><th>Остаток при возвращении</th><th>Расход фактический</th><th>Расход по норме</th><th>Экономия (+) / перерасход (-)</th></tr><tr><td>Бензин</td><td></td><td></td><td></td><td></td><td></td><td></td></tr><tr><td>Газ</td><td></td><td></td><td></td><td></td><td></td><td></td></tr></table>' +
        '<div class="signatures"><div>М.П.</div><div>Сдал водитель<br><span>________________________</span><small>подпись&nbsp;&nbsp;&nbsp;&nbsp; Ф.И.О.</small></div><div>Проверил бухгалтер<br><span>________________________</span><small>подпись&nbsp;&nbsp;&nbsp;&nbsp; Ф.И.О.</small></div></div></section>';
    }
    var sheets=printItems.map(sheet).join('');
    var doc='<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>Путевые листы — ' + esc(driver.name) + '</title><style>' +
      '@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}html,body{margin:0;padding:0;color:#111;font:11px Arial,sans-serif}.waybill-sheet{width:277mm;min-height:0;page-break-after:always;break-after:page}.waybill-sheet:last-child{page-break-after:auto;break-after:auto}.heading-row{display:grid;grid-template-columns:1fr auto 1fr;align-items:baseline;gap:2mm;margin-bottom:7mm}h1{text-align:center;font-size:15px;margin:0 0 1mm;white-space:nowrap;grid-column:2}.validity{font-size:9px;margin:0;white-space:nowrap;grid-column:3;justify-self:end}table{width:100%;border:0.7px solid #777;border-collapse:collapse;table-layout:fixed;margin-bottom:2.5mm}td,th{border:0.45px solid #aaa;padding:2px 3px;vertical-align:middle;overflow-wrap:anywhere}th{text-align:center;font-weight:700}.head-grid td{height:19mm;line-height:1.2;font-size:10.5px}.trip-table th{height:9mm;font-size:9.5px;line-height:1.15}.trip-table td{text-align:center;font-size:10px}.column-numbers td{height:4mm;font-size:9px}.writing-area td{height:68mm}.route-cell{vertical-align:top;padding-top:2mm;font-size:10px}.fuel-table{width:62%;margin:2mm 0 0}.fuel-table th{font-size:9.5px;height:7mm;line-height:1.15;padding:2px}.fuel-table td{height:6mm;font-size:10px}.signatures{width:62%;display:grid;grid-template-columns:.7fr 1.15fr 1.15fr;gap:10mm;margin-top:4mm;align-items:end;font-size:10px;transform:translateY(5mm)}.signatures div{min-height:11mm}.signatures span{display:block;margin-top:4mm}.signatures small{display:block;text-align:center;font-size:8.5px}.signatures div:first-child{align-self:end}@media screen{body{padding:10px;background:#eee}.waybill-sheet{background:#fff;margin:0 auto 10px;box-shadow:0 1px 8px #bbb}}@media print{html,body{width:100%;margin:0;padding:0}.waybill-sheet{width:100%;min-height:0}}' +
      '</style></head><body>' + sheets + '</body></html>';
    printHtmlInFrame(doc,function(){
      var accepted=window.confirm('Путевые листы действительно распечатаны?\n\nНажмите «ОК», если печать выполнена. Если нажали «Отмена» в окне печати или не печатали — нажмите «Отмена» здесь.');
      if(!accepted){showToast('Печать отменена. Записи в журнал не добавлены.');return;}
      var committed=[];
      printItems.forEach(function(item){
        var model=state.models.find(function(m){return String(m.id)===String(item.car.modelId);});
        var rec={id:nextEntityId(),number:item.number,date:today,carId:item.car.id,car:item.car.name,driverId:driver.id,driver:driver.name,modelName:model?model.name:'',odoStart:'',odoEnd:'',fuelStart:'',fuelIssued:'',fuelEnd:'',fuelNorm:model&&model.norm!=null?num(model.norm):0,route:'',note:'Бланк напечатан — ожидает заполнения со скана',status:'printed',printDate:today,organizationSnapshot:JSON.parse(JSON.stringify(state.organization))};
        state.waybills.push(rec);committed.push(rec);
      });
      state.waybillCounters=state.waybillCounters||{};
      state.waybillCounters[sequenceYear]=sequenceMax;
      if(!saveToStorage())return;renderList();
      showToast('В журнал добавлено бланков: '+committed.length);
    });
  }

  function bindDictActionMenu(list) {
    if (!list) return;
    list.onclick = function (e) {
      var trigger = e.target.closest('.dict-menu-trigger');
      if (trigger) {
        var current = trigger.closest('.dict-menu-wrap');
        var wasOpen = current.classList.contains('is-open');
        document.querySelectorAll('.dict-menu-wrap.is-open').forEach(function (item) {
          item.classList.remove('is-open');
          item.querySelector('.dict-menu-popup').hidden = true;
          item.querySelector('.dict-menu-trigger').setAttribute('aria-expanded', 'false');
        });
        if (!wasOpen) {
          current.classList.add('is-open');
          current.querySelector('.dict-menu-popup').hidden = false;
          trigger.setAttribute('aria-expanded', 'true');
        }
        e.preventDefault();
        return;
      }
      var open = list.querySelectorAll('.dict-menu-wrap.is-open');
      open.forEach(function (item) {
        item.classList.remove('is-open');
        item.querySelector('.dict-menu-popup').hidden = true;
        item.querySelector('.dict-menu-trigger').setAttribute('aria-expanded', 'false');
      });
    };
  }


  function carCurrentOdometer(carId){
    return state.waybills.filter(function(w){return String(w.carId)===String(carId)&&isFinite(parseNum(w.odoEnd));}).reduce(function(max,w){return Math.max(max,Number(w.odoEnd)||0);},0);
  }
  function reminderState(reminder,odometer){
    if(reminder.completedAt)return 'done';
    var today=todayISO(),soonDate=new Date();soonDate.setDate(soonDate.getDate()+30);
    var soonDateIso=soonDate.getFullYear()+'-'+String(soonDate.getMonth()+1).padStart(2,'0')+'-'+String(soonDate.getDate()).padStart(2,'0');
    var dueDate=!!reminder.dueDate&&reminder.dueDate<=today,nearDate=!!reminder.dueDate&&reminder.dueDate>today&&reminder.dueDate<=soonDateIso;
    var dueOdo=reminder.dueOdometer!=null&&Number(reminder.dueOdometer)<=odometer,nearOdo=reminder.dueOdometer!=null&&Number(reminder.dueOdometer)>odometer&&Number(reminder.dueOdometer)-odometer<=1000;
    if(dueDate||dueOdo)return 'due';if(nearDate||nearOdo)return 'soon';return 'normal';
  }
  function carAttention(carId){
    var odometer=carCurrentOdometer(carId),active=state.reminders.filter(function(r){return String(r.carId)===String(carId)&&!r.completedAt;});
    var due=active.filter(function(r){return reminderState(r,odometer)==='due';}).length,soon=active.filter(function(r){return reminderState(r,odometer)==='soon';}).length;
    return {status:due?'due':(soon?'soon':'normal'),count:due||soon,odometer:odometer};
  }
  function carAttentionButton(carId){
    var info=carAttention(carId),label=info.status==='due'?'Есть просроченное обслуживание':(info.status==='soon'?'Скоро срок обслуживания':'Проблем нет');
    return '<button type="button" class="car-attention '+info.status+'" data-car-detail="'+esc(carId)+'" aria-label="'+label+'" title="'+label+' · Открыть карточку автомобиля"></button>';
  }
  function reminderDefaultTitle(type){
    return ({oil:'Заменить масло',filters:'Заменить фильтры',maintenance:'Провести техническое обслуживание',inspection:'Пройти техосмотр',insurance:'Продлить страховку',tires:'Поменять шины',other:''})[type]||'';
  }
  function reminderDisplayTitle(reminder){
    var base=reminderDefaultTitle(reminder.type);
    if(!base)return reminder.title||'Другое обслуживание';
    var saved=String(reminder.title||'').trim();
    if(!saved||/^(замена|заменить|масло|фильтры|то|техосмотр|страховка|шины)$/i.test(saved))return base;
    if(saved.toLowerCase()===base.toLowerCase())return base;
    return saved;
  }
  function renderCarDetail(carId,focusReminders){
    var car=state.cars.find(function(c){return String(c.id)===String(carId);});if(!car)return;
    var model=state.models.find(function(m){return String(m.id)===String(car.modelId);}),driver=state.drivers.find(function(d){return String(d.id)===String(car.driverId);}),odometer=carCurrentOdometer(carId);
    var waybills=state.waybills.filter(function(w){return String(w.carId)===String(carId);}).sort(function(a,b){return (b.date||'').localeCompare(a.date||'');});
    var repairs=state.repairs.filter(function(r){return String(r.carId)===String(carId);}).sort(function(a,b){return (b.date||'').localeCompare(a.date||'');});
    var reminders=state.reminders.filter(function(r){return String(r.carId)===String(carId);}).sort(function(a,b){return (a.completedAt?1:0)-(b.completedAt?1:0)||(a.dueDate||'9999').localeCompare(b.dueDate||'9999');});
    var active=reminders.filter(function(r){return !r.completedAt;});
    var reminderHtml=reminders.length?reminders.map(function(r){
      var status=reminderState(r,odometer),statusText=r.completedAt?'Выполнено':(status==='due'?'Требует внимания':(status==='soon'?'Скоро':'Запланировано'));
      return '<article class="car-reminder '+(r.completedAt?'is-done':status)+'"><div><b>'+esc(r.title)+'</b><span class="car-reminder-status">'+statusText+'</span></div><p>'+(r.dueDate?'Дата: '+fmtDate(r.dueDate):'')+(r.dueDate&&r.dueOdometer?' · ':'')+(r.dueOdometer!=null?'Пробег: '+fmtNum(r.dueOdometer)+' км':'')+'</p>'+(r.note?'<small>'+esc(r.note)+'</small>':'')+(r.completedAt?'<small>Выполнено '+fmtDate(r.completedAt)+(r.completedOdometer!=null?' · '+fmtNum(r.completedOdometer)+' км':'')+'</small>':'')+'<div class="car-reminder-actions">'+(r.completedAt?'':'<button type="button" class="btn-small btn-success" data-reminder-complete="'+r.id+'">Отметить выполненным</button>')+'<button type="button" class="btn-small btn-danger" data-reminder-delete="'+r.id+'">Удалить</button></div>'+'</article>';
    }).join(''):'<p class="empty-state">Напоминаний пока нет. Добавьте первое ниже.</p>';
    var wbHtml=waybills.length?'<div class="table-wrap"><table><thead><tr><th>Дата</th><th>№</th><th>Водитель</th><th>Пробег</th></tr></thead><tbody>'+waybills.slice(0,30).map(function(w){return '<tr><td>'+esc(fmtDate(w.date))+'</td><td>'+esc(w.number||'')+'</td><td>'+esc(w.driver||'')+'</td><td>'+fmtNum((Number(w.odoEnd)||0)-(Number(w.odoStart)||0))+' км</td></tr>';}).join('')+'</tbody></table></div>':'<p>Путевых листов пока нет.</p>';
    var repairHtml=repairs.length?repairs.slice(0,20).map(function(r){return '<div class="car-history-line"><b>'+esc(fmtDate(r.date))+'</b> · '+esc(r.description||'')+' <span>'+esc(({required:'Требуется ремонт',progress:'В ремонте',done:'Отремонтировано'})[r.status]||'')+'</span></div>';}).join(''):'<p>Записей о ремонте пока нет.</p>';
    $('car-detail-content').innerHTML='<h3 id="car-detail-title">'+(model&&model.image?'<img src="'+esc(model.image)+'" alt="" width="34" height="34" style="object-fit:contain;vertical-align:middle;margin-right:8px;">':'')+esc(car.name)+'</h3>'+
      '<div class="car-detail-summary"><span><small>Модель</small><b>'+esc(model?model.name:'Не указана')+'</b></span><span><small>Водитель</small><b>'+esc(driver?driver.name:'Не закреплён')+'</b></span><span><small>Текущий пробег по журналу</small><b>'+fmtNum(odometer)+' км</b></span></div>'+
      '<section class="car-detail-section" id="car-detail-reminders"><h4>Напоминания <small>('+active.length+' активных)</small></h4>'+reminderHtml+
      '<form id="car-reminder-form" class="car-reminder-form"><b>Добавить напоминание</b><label>Что обслуживаем<select name="type"><option value="oil">Масло — заменить</option><option value="filters">Фильтры — заменить</option><option value="maintenance">ТО — провести обслуживание</option><option value="inspection">Техосмотр — пройти</option><option value="insurance">Страховка — продлить</option><option value="tires">Шины — поменять</option><option value="other">Другое</option></select></label><label>Уточнение<input name="details" maxlength="120" placeholder="Необязательно; например, передние тормозные колодки"></label><div class="car-reminder-form-grid"><label>Дата<input name="dueDate" type="date"></label><label>Пробег, км<input name="dueOdometer" type="number" min="0" step="1" placeholder="Например, '+(odometer+10000)+'"></label></div><label class="car-reminder-note">Примечание<input name="note" maxlength="300" placeholder="Необязательно"></label><button class="btn-primary" type="submit">Добавить напоминание</button><small>Выберите обслуживание и укажите дату и/или пробег. Сработает первое наступившее условие.</small></form></section>'+
      '<section class="car-detail-section"><h4>История путевых листов</h4>'+wbHtml+'</section><section class="car-detail-section"><h4>История ремонтов</h4>'+repairHtml+'</section>';
    $('car-detail-overlay').dataset.carId=String(carId);$('car-detail-overlay').classList.add('show');
    if(focusReminders){var section=$('car-detail-reminders');if(section)section.scrollIntoView({block:'start'});}
  }
  function closeCarDetail(){$('car-detail-overlay').classList.remove('show');}
  function bindCarDetailEvents(){
    $('car-detail-close').addEventListener('click',closeCarDetail);
    $('car-detail-overlay').addEventListener('click',function(e){
      if(e.target===this){closeCarDetail();return;}
      var complete=e.target.closest('[data-reminder-complete]');
      if(complete){var reminder=state.reminders.find(function(r){return String(r.id)===complete.dataset.reminderComplete;});if(!reminder)return;reminder.completedAt=todayISO();reminder.completedOdometer=carCurrentOdometer(reminder.carId);if(!saveToStorage())return;renderCarDetail(reminder.carId,true);renderDicts();showToast('Напоминание отмечено выполненным');return;}
      var remove=e.target.closest('[data-reminder-delete]');
      if(remove){var id=remove.dataset.reminderDelete,entry=state.reminders.find(function(r){return String(r.id)===id;});if(!entry)return;showConfirm('Удалить напоминание','Удалить это напоминание и его запись из истории?','Удалить',function(){state.reminders=state.reminders.filter(function(r){return String(r.id)!==id;});if(!saveToStorage())return;renderCarDetail(entry.carId,true);renderDicts();});}
    });
    $('car-detail-overlay').addEventListener('submit',function(e){
      if(e.target.id!=='car-reminder-form')return;e.preventDefault();
      var form=e.target,type=form.elements.type.value,details=form.elements.details.value.trim(),title=reminderDefaultTitle(type),dueDate=form.elements.dueDate.value,dueRaw=form.elements.dueOdometer.value.trim(),dueOdometer=dueRaw===''?null:parseNum(dueRaw);
      if(type==='other'&&!details){showToast('Укажите, что именно нужно сделать',true);return;}
      if(details)title=type==='other'?details:title+' — '+details;
      if(!title){showToast('Не удалось определить обслуживание',true);return;}
      if(!dueDate&&dueOdometer===null){showToast('Укажите дату или пробег',true);return;}
      if(dueOdometer!==null&&(!isFinite(dueOdometer)||dueOdometer<0)){showToast('Проверьте значение пробега',true);return;}
      var carId=$('car-detail-overlay').dataset.carId;
      state.reminders.push({id:nextEntityId(),carId:Number(carId),title:title,type:form.elements.type.value,dueDate:dueDate,dueOdometer:dueOdometer,note:form.elements.note.value.trim(),createdAt:todayISO(),completedAt:'',completedOdometer:null});
      if(!saveToStorage())return;renderCarDetail(carId,true);renderDicts();showToast('Напоминание сохранено');
    });
  }

  function renderDicts() {
    renderDriverWaybillBuilder();
    if ($('dict-org-name')) $('dict-org-name').value = state.organization.name || '';
    if ($('dict-org-director')) $('dict-org-director').value = state.organization.director || '';
    if ($('dict-org-chief')) $('dict-org-chief').value = state.organization.chief || '';
    if ($('dict-org-ogrn')) $('dict-org-ogrn').value = state.organization.ogrn || '';
    if ($('dict-org-inn')) $('dict-org-inn').value = state.organization.inn || '';
    if ($('dict-org-kpp')) $('dict-org-kpp').value = state.organization.kpp || '';
    if ($('dict-org-legal-address')) $('dict-org-legal-address').value = state.organization.legalAddress || '';
    if ($('dict-org-actual-address')) $('dict-org-actual-address').value = state.organization.actualAddress || '';
    if ($('dict-org-phone')) $('dict-org-phone').value = state.organization.phone || '';
    if ($('dict-org-email')) $('dict-org-email').value = state.organization.email || '';
    if ($('dict-org-route-default')) $('dict-org-route-default').value = state.organization.routeDefault || '';
    if ($('dict-act-executor')) $('dict-act-executor').value = state.organization.executor || '';
    if ($('dict-act-executor-inn')) $('dict-act-executor-inn').value = state.organization.executorInn || '';
    if ($('dict-act-contract-number')) $('dict-act-contract-number').value = state.organization.contractNumber || '';
    if ($('dict-act-contract-date')) $('dict-act-contract-date').value = state.organization.contractDate || '';

    var carsUl = $('dict-cars-list');
    var modelsUl = $('dict-models-list');
    var modelSelect = $('dict-car-model');
    var drvUl = $('dict-drivers-list');
    if (modelSelect) { var oldModel=modelSelect.value; modelSelect.innerHTML='<option value="">— выберите модель —</option>'+state.models.map(function(m){return '<option value="'+m.id+'">'+esc(m.name)+' (норма '+(m.norm!=null?esc(m.norm):'не задана')+')</option>';}).join(''); modelSelect.value=oldModel; }
    modelsUl.innerHTML = state.models.length ? state.models.map(function(m){return '<li><span style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">'+(m.image?'<img src="'+esc(m.image)+'" alt="" width="32" height="32" style="width:32px;height:32px;object-fit:contain;border:1px solid #dce3e8;border-radius:5px;background:#fff;">':'<span style="width:32px;height:32px;border:1px dashed #b0bec5;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;color:#90a4ae;font-size:10px;">32×32</span>')+'<input type="text" data-model-name="'+m.id+'" value="'+esc(m.name)+'" style="max-width:180px;padding:6px;border:1px solid #cfd8dc;border-radius:6px;"><label class="meta">Норма газа, л/100 км: <input type="text" inputmode="decimal" data-model-norm="'+m.id+'" value="'+(m.norm!=null?esc(m.norm):'')+'" style="width:95px;padding:6px;"></label><label class="btn-small" style="cursor:pointer;">'+(m.image?'Заменить фото':'Добавить фото')+'<input type="file" accept="image/*" data-model-image="'+m.id+'" style="display:none;"></label>'+(m.image?'<button class="btn-small" type="button" data-remove-model-image="'+m.id+'">Убрать фото</button>':'')+'</span><span class="dict-menu-wrap"><button class="dict-menu-trigger" type="button" aria-label="Действия с моделью" aria-expanded="false" title="Действия">⋯</button><span class="dict-menu-popup" hidden><button class="dict-menu-danger" type="button" data-del-model="'+m.id+'">Удалить</button></span></span></li>';}).join('') : '<li>Добавьте первую модель выше.</li>';
    var carDriverSelect = $('dict-car-driver');
    if (carDriverSelect) {
      var selectedDriver = carDriverSelect.value;
      carDriverSelect.innerHTML = '<option value="">Без закреплённого водителя</option>' + state.drivers.map(function (d) {
        return '<option value="' + d.id + '">' + esc(d.name) + '</option>';
      }).join('');
      carDriverSelect.value = selectedDriver;
    }

    if (state.cars.length === 0) {
      carsUl.innerHTML = '<li style="color:#78909c; justify-content:center;">Пока нет ни одного автомобиля. Добавьте первый выше.</li>';
    } else {
      carsUl.innerHTML = state.cars.slice().sort(function (a, b) { var an=String(a.name||'').replace(/\\D/g,''); var bn=String(b.name||'').replace(/\\D/g,''); var ai=an?Number(an):Number.POSITIVE_INFINITY; var bi=bn?Number(bn):Number.POSITIVE_INFINITY; return ai-bi || String(a.name||'').localeCompare(String(b.name||''),'ru',{numeric:true,sensitivity:'base'}); }).map(function (c, carIndex) {
        var driverOptions = '<option value="">— не закреплён —</option>' + state.drivers.map(function (d) {
          return '<option value="' + d.id + '"' + (String(c.driverId || '') === String(d.id) ? ' selected' : '') + '>' + esc(d.name) + '</option>';
        }).join('');
        var carModel=state.models.find(function(m){return String(m.id)===String(c.modelId);});
        var modelName=carModel ? carModel.name : 'Модель не указана';
        return '<li class="car-dict-item">' +
          '<div class="car-dict-identity">' + carAttentionButton(c.id) + (carModel&&carModel.image?'<img src="'+esc(carModel.image)+'" alt="" width="28" height="28">':'<span class="car-dict-placeholder">—</span>') +
          '<b>' + esc(c.name) + '</b></div>' +
          '<div class="car-dict-field car-dict-model">' + (carIndex === 0 ? '<span>Модель</span>' : '') + '<span class="car-dict-model-name">' + esc(modelName) + '</span></div>' +
          '<label class="car-dict-field">' + (carIndex === 0 ? '<span>Водитель</span>' : '') + '<select aria-label="Водитель автомобиля" data-car-driver="' + c.id + '">' + driverOptions + '</select></label>' +
          '<span class="dict-menu-wrap"><button class="dict-menu-trigger" type="button" aria-label="Действия с автомобилем" aria-expanded="false" title="Действия">⋯</button><span class="dict-menu-popup" hidden><button class="dict-menu-danger" type="button" data-del-car="' + c.id + '">Удалить</button></span></span></li>';
      }).join('');
    }

    if (state.drivers.length === 0) {
      drvUl.innerHTML = '<li style="color:#78909c; justify-content:center;">Пока нет ни одного водителя. Добавьте первого выше.</li>';
    } else {
      drvUl.innerHTML = state.drivers.slice().sort(function (a, b) { return String(a.name||'').localeCompare(String(b.name||''),'ru',{sensitivity:'base'}); }).map(function (d, driverIndex) {
        return '<li class="driver-dict-item">' +
          '<div class="driver-dict-fields">' +
            '<label>' + (driverIndex === 0 ? '<span>ФИО</span>' : '') + '<input type="text" data-driver-field="name" data-driver-id="' + d.id + '" value="' + esc(d.name) + '" aria-label="ФИО водителя"></label>' +
            '<label>' + (driverIndex === 0 ? '<span>Табельный №</span>' : '') + '<input type="text" data-driver-field="personnelNumber" data-driver-id="' + d.id + '" value="' + esc(d.personnelNumber || '') + '" placeholder="Не указан" aria-label="Табельный номер"></label>' +
            '<label>' + (driverIndex === 0 ? '<span>Водительское удостоверение</span>' : '') + '<input type="text" data-driver-field="licenseNumber" data-driver-id="' + d.id + '" value="' + esc(d.licenseNumber || '') + '" placeholder="Не указано" aria-label="Номер водительского удостоверения"></label>' +
          '</div>' +
          '<span class="dict-menu-wrap"><button class="dict-menu-trigger" type="button" aria-label="Действия с водителем" aria-expanded="false" title="Действия">⋯</button><span class="dict-menu-popup" hidden><button class="dict-menu-danger" type="button" data-del-drv="' + d.id + '">Удалить</button></span></span></li>';
      }).join('');
    }

    bindDictActionMenu(modelsUl);
    bindDictActionMenu(carsUl);
    bindDictActionMenu(drvUl);

    modelsUl.querySelectorAll('input[data-model-image]').forEach(function(input){input.addEventListener('change',function(){var file=input.files&&input.files[0],id=input.dataset.modelImage,m=state.models.find(function(x){return String(x.id)===String(id);});if(!file||!m)return;if(!file.type||file.type.indexOf('image/')!==0){showToast('Выберите файл изображения',true);input.value='';return;}if(file.size>5*1024*1024){showToast('Размер изображения не должен превышать 5 МБ',true);input.value='';return;}var reader=new FileReader();reader.onload=function(){var img=new Image();img.onload=function(){var canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;var ctx=canvas.getContext('2d');var scale=Math.min(32/img.width,32/img.height),w=Math.max(1,Math.round(img.width*scale)),h=Math.max(1,Math.round(img.height*scale));ctx.clearRect(0,0,32,32);ctx.drawImage(img,(32-w)/2,(32-h)/2,w,h);m.image=canvas.toDataURL('image/png');if(!saveToStorage())return;renderDicts();showToast('Миниатюра модели сохранена');};img.onerror=function(){showToast('Не удалось прочитать изображение',true);};img.src=reader.result;};reader.onerror=function(){showToast('Не удалось загрузить файл',true);};reader.readAsDataURL(file);});});
    modelsUl.querySelectorAll('button[data-remove-model-image]').forEach(function(btn){btn.addEventListener('click',function(){var m=state.models.find(function(x){return String(x.id)===btn.dataset.removeModelImage;});if(!m)return;delete m.image;if(!saveToStorage())return;renderDicts();showToast('Картинка модели удалена');});});
    modelsUl.querySelectorAll('input[data-model-name]').forEach(function(input){input.addEventListener('change',function(){var m=state.models.find(function(x){return String(x.id)===input.dataset.modelName;});if(!m)return;var name=input.value.trim();if(!name){input.value=m.name;showToast('Название модели не может быть пустым',true);return;}if(state.models.some(function(x){return x.id!==m.id&&x.name.toLowerCase()===name.toLowerCase();})){input.value=m.name;showToast('Такая модель уже есть',true);return;}m.name=name;if(!saveToStorage())return;renderDicts();showToast('Название модели обновлено');});});
    modelsUl.querySelectorAll('input[data-model-norm]').forEach(function(input){input.addEventListener('change',function(){var m=state.models.find(function(x){return String(x.id)===input.dataset.modelNorm;});if(!m)return;var v=input.value.trim()===''?null:parseNum(input.value);if(v!==null&&(isNaN(v)||v<0)){showToast('Введите корректную норму',true);input.value=m.norm!=null?m.norm:'';return;}m.norm=v;if(!saveToStorage())return;showToast('Норма модели обновлена');});});
    modelsUl.querySelectorAll('button[data-del-model]').forEach(function(btn){btn.addEventListener('click',function(){var id=parseInt(btn.dataset.delModel,10);if(state.cars.some(function(c){return String(c.modelId)===String(id); })){showToast('Сначала назначьте автомобилям другую модель',true);return;}showConfirm('Удалить модель','Удалить модель из справочника?','Удалить',function(){state.models=state.models.filter(function(m){return m.id!==id;});if(!saveToStorage())return;renderDicts();});});});

    carsUl.querySelectorAll('button[data-car-detail]').forEach(function(btn){btn.addEventListener('click',function(){renderCarDetail(btn.dataset.carDetail,false);});});
    carsUl.querySelectorAll('select[data-car-driver]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var carId = parseInt(sel.dataset.carDriver, 10);
        var car = state.cars.find(function (c) { return c.id === carId; });
        if (!car) return;
        car.driverId = sel.value ? parseInt(sel.value, 10) : null;
        if(!saveToStorage())return;
        showToast('Связь автомобиля с водителем обновлена');
      });
    });

    carsUl.querySelectorAll('button[data-del-car]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = parseInt(btn.dataset.delCar, 10);
        var usedWaybills = state.waybills.filter(function (w) { return String(w.carId) === String(id); }).length;
        var usedRepairs = state.repairs.filter(function (r) { return String(r.carId) === String(id); }).length;
        var used = usedWaybills + usedRepairs;
        var msg = used ? 'Автомобиль используется: '+usedWaybills+' путевых листов, '+usedRepairs+' записей о ремонте. Удалить из справочника? Исторические записи сохранят название машины.' : 'Удалить автомобиль из справочника?';
        showConfirm('Удалить автомобиль', msg, 'Удалить', function () {
          state.cars = state.cars.filter(function (c) { return c.id !== id; });
          if(!saveToStorage())return;
          renderDicts();
          refreshFormSelects();
          showToast('Автомобиль удалён');
        });
      });
    });

    drvUl.querySelectorAll('input[data-driver-field]').forEach(function (input) {
      input.addEventListener('change', function () {
        var d = state.drivers.find(function (x) { return String(x.id) === String(input.dataset.driverId); });
        if (!d) return;
        var field = input.dataset.driverField;
        var value = input.value.trim();
        if (field === 'name' && !value) {
          input.value = d.name || '';
          showToast('ФИО не может быть пустым', true);
          return;
        }
        if (field === 'name' && value !== (d.name || '')) {
          var previousName = d.name || '';
          input.value = previousName;
          showConfirm(
            'Внимание: изменение ФИО',
            'ФИО водителя связано с путевыми листами и другими данными программы. Изменение имени может повлиять на отображение связанных записей, печатных форм. Меняйте ФИО только если это действительно необходимо. Продолжить?',
            'Изменить ФИО',
            function () {
              d.name = value;
              if(!saveToStorage())return;
              refreshFormSelects();
              renderDicts();
              showToast('ФИО водителя обновлено');
            }
          );
          return;
        }
        d[field] = value;
        if(!saveToStorage())return;
        refreshFormSelects();
        renderDicts();
        showToast('Данные водителя сохранены');
      });
    });
    drvUl.querySelectorAll('button[data-del-drv]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = parseInt(btn.dataset.delDrv, 10);
        var used = state.waybills.filter(function (w) { return String(w.driverId) === String(id); }).length;
        var msg = used ? 'Водитель используется в '+used+' путевых листах. Удалить из справочника? Исторические записи сохранят ФИО.' : 'Удалить водителя из справочника?';
        showConfirm('Удалить водителя', msg, 'Удалить', function () {
          state.drivers = state.drivers.filter(function (d) { return d.id !== id; });
          state.cars.forEach(function (c) { if (String(c.driverId || '') === String(id)) c.driverId = null; });
          if(!saveToStorage())return;
          renderDicts();
          refreshFormSelects();
          showToast('Водитель удалён');
        });
      });
    });
  }

  function addModelFromDict() {
    var name=$('dict-model-input').value.trim(), norm=parseNum($('dict-model-norm').value);
    if(!name){showToast('Введите название модели',true);return;}
    if(!isNaN(norm)&&norm<0){showToast('Норма не может быть отрицательной',true);return;}
    if(state.models.some(function(m){return m.name.toLowerCase()===name.toLowerCase();})){showToast('Такая модель уже есть',true);return;}
    state.models.push({id:nextEntityId(),name:name,norm:isNaN(norm)?null:norm});if(!saveToStorage())return;
    $('dict-model-input').value='';$('dict-model-norm').value='';renderDicts();showToast('Модель добавлена');
  }

  function addCarFromDict() {
    var name = $('dict-car-input').value.trim();
    if (!name) { showToast('Введите название автомобиля', true); return; }
    var modelId = $('dict-car-model').value;
    if (!modelId) { showToast('Сначала выберите модель', true); return; }
    var driverId = $('dict-car-driver').value;
    state.cars.push({ id: nextEntityId(), name: name, modelId: parseInt(modelId,10), driverId: driverId ? parseInt(driverId, 10) : null });
    if(!saveToStorage())return;
    $('dict-car-input').value = '';
    $('dict-car-model').value = '';
    $('dict-car-driver').value = '';
    renderDicts();
    refreshFormSelects();
    showToast('Автомобиль добавлен');
  }

  function addDriverFromDict() {
    var name = $('dict-driver-input').value.trim();
    var personnelNumber = $('dict-driver-personnel').value.trim();
    var licenseNumber = $('dict-driver-license').value.trim();
    if (!name) { showToast('Введите ФИО водителя', true); return; }
    state.drivers.push({ id: nextEntityId(), name: name, personnelNumber: personnelNumber, licenseNumber: licenseNumber });
    if(!saveToStorage())return;
    $('dict-driver-input').value = '';
    $('dict-driver-personnel').value = '';
    $('dict-driver-license').value = '';
    renderDicts(); refreshFormSelects(); showToast('Водитель добавлен');
  }

  function quickAddCar() {
    var name = prompt('Введите название автомобиля (марка и госномер):');
    if (!name) return;
    name = name.trim();
    if (!name) return;
    var modelName = prompt('Модель автомобиля:'); if (!modelName) return; modelName=modelName.trim();
    var model = state.models.find(function(m){return m.name.toLowerCase()===modelName.toLowerCase();});
    if (!model) { var normStr=prompt('Норма газа для модели, л на 100 км:','10'); var norm=parseNum(normStr); model={id:nextEntityId(),name:modelName,norm:isNaN(norm)?null:norm}; state.models.push(model); }
    var id = nextEntityId(); var selectedDriverId = $('f-driver').value;
    state.cars.push({ id:id, name:name, modelId:model.id, driverId:selectedDriverId?parseInt(selectedDriverId,10):null });
    if(!saveToStorage())return;
    refreshFormSelects();
    $('f-car').value = String(id);
    showToast('Автомобиль добавлен в справочник');
  }

  function quickAddDriver() {
    var name = prompt('Введите ФИО водителя:');
    if (!name) return;
    name = name.trim();
    if (!name) return;
    var id = nextEntityId();
    var personnelNumber = prompt('Табельный номер водителя:', '') || '';
    var licenseNumber = prompt('Номер водительского удостоверения:', '') || '';
    state.drivers.push({ id: id, name: name, personnelNumber: personnelNumber.trim(), licenseNumber: licenseNumber.trim() });
    if(!saveToStorage())return;
    refreshFormSelects();
    $('f-driver').value = String(id);
    showToast('Водитель добавлен в справочник');
  }


  var RepairModule=window.UchetGsmRepairs;
  var repairItemTotal=RepairModule.itemTotal;
  var repairTotal=RepairModule.total;
  var personShortName=RepairModule.personShortName;
  function refreshRepairCarSelects(){ $('repair-car').innerHTML='<option value="">— выберите автомобиль —</option>'+state.cars.map(function(c){return '<option value="'+c.id+'">'+esc(c.name)+'</option>';}).join('');var old=$('repair-filter-car').value;$('repair-filter-car').innerHTML='<option value="">Все автомобили</option>'+state.cars.map(function(c){return '<option value="'+c.id+'">'+esc(c.name)+'</option>';}).join('');$('repair-filter-car').value=old;}
  function addRepairItem(x){x=x||{name:'',qty:1,price:0};var tr=document.createElement('tr');tr.innerHTML='<td><input data-ri-name placeholder="Запчасть или работа" value="'+esc(x.name)+'"></td><td><input data-ri-qty type="number" min="0.01" step="any" value="'+esc(x.qty)+'"></td><td><input data-ri-price type="number" min="0" step="any" value="'+esc(x.price)+'"></td><td data-ri-sum>'+fmtNum(repairItemTotal(x))+'</td><td class="no-print"><button type="button" class="btn-small btn-danger" data-ri-delete>×</button></td>';$('repair-items').appendChild(tr);tr.querySelectorAll('input').forEach(function(i){i.addEventListener('input',updateRepairTotal);});tr.querySelector('[data-ri-delete]').addEventListener('click',function(){tr.remove();updateRepairTotal();});updateRepairTotal();}
  function updateRepairTotal(){var total=0;$('repair-items').querySelectorAll('tr').forEach(function(tr){var q=parseNum(tr.querySelector('[data-ri-qty]').value),p=parseNum(tr.querySelector('[data-ri-price]').value),v=(isNaN(q)?0:q)*(isNaN(p)?0:p);total+=v;tr.querySelector('[data-ri-sum]').textContent=fmtNum(v);});$('repair-total').textContent=fmtNum(total);}
  function openRepairEditor(id){state.editingRepairId=id==null?null:id;var r=id==null?null:state.repairs.find(function(x){return String(x.id)===String(id);});refreshRepairCarSelects();$('repair-form-title').textContent=r?'Редактирование записи о ремонте':'Новая служебная записка / ремонт';$('repair-date').value=r?r.date:todayISO();$('repair-car').value=r?String(r.carId):'';$('repair-status').value=r?r.status||'required':'required';$('repair-description').value=r?r.description||'':'';$('repair-note').value=r?r.note||'':'';$('repair-items').innerHTML='';(r&&r.items&&r.items.length?r.items:[{name:'',qty:1,price:0}]).forEach(addRepairItem);$('repair-editor').style.display='block';$('repair-editor').classList.add('modal-editor-open');repairFormSnapshot=repairFormValues();setTimeout(function(){$('repair-date').focus();},30);}
  function saveRepair(){var date=$('repair-date').value,carId=$('repair-car').value,description=$('repair-description').value.trim(),items=[];$('repair-items').querySelectorAll('tr').forEach(function(tr){var name=tr.querySelector('[data-ri-name]').value.trim(),qty=parseNum(tr.querySelector('[data-ri-qty]').value),price=parseNum(tr.querySelector('[data-ri-price]').value);if(name||(!isNaN(qty)&&qty)||(!isNaN(price)&&price))items.push({name:name,qty:qty,price:price});});if(!date||!carId||!description){showToast('Укажите дату, автомобиль и описание неисправности',true);return;}if(!items.length||items.some(function(x){return!x.name||isNaN(x.qty)||x.qty<=0||isNaN(x.price)||x.price<0;})){showToast('Заполните наименование, количество и цену каждой позиции',true);return;}var car=state.cars.find(function(c){return String(c.id)===String(carId);}),previousRepair=state.editingRepairId!=null?state.repairs.find(function(x){return String(x.id)===String(state.editingRepairId);}):null,repairDriver=previousRepair&&previousRepair.driver?{id:previousRepair.driverId,name:previousRepair.driver}:null;if(!repairDriver&&car&&car.driverId!=null)repairDriver=state.drivers.find(function(d){return String(d.id)===String(car.driverId);})||null;if(!repairDriver){var latestRepairWaybill=state.waybills.filter(function(w){return String(w.carId)===String(carId)&&w.driver;}).sort(function(a,b){return (b.date||'').localeCompare(a.date||'');})[0];if(latestRepairWaybill)repairDriver={id:latestRepairWaybill.driverId,name:latestRepairWaybill.driver};}var r={id:state.editingRepairId!=null?state.editingRepairId:nextEntityId(),date:date,carId:Number(carId),car:car?car.name:'',driverId:repairDriver&&repairDriver.id!=null?repairDriver.id:null,driver:repairDriver&&repairDriver.name?repairDriver.name:'',description:description,items:items,status:$('repair-status').value,note:$('repair-note').value.trim(),organizationSnapshot:previousRepair&&previousRepair.organizationSnapshot?previousRepair.organizationSnapshot:JSON.parse(JSON.stringify(state.organization))};var idx=state.repairs.findIndex(function(x){return String(x.id)===String(r.id);});if(idx<0)state.repairs.push(r);else state.repairs[idx]=r;if(!saveToStorage())return;repairFormSnapshot='';state.editingRepairId=null;$('repair-editor').style.display='none';$('repair-editor').classList.remove('modal-editor-open');renderRepairs();showToast('Запись о ремонте сохранена');}
  function renderRepairs(){
    if(!$('repairs-body'))return;
    refreshRepairCarSelects();
    var s=$('repair-search').value.toLowerCase().trim(),c=$('repair-filter-car').value,st=$('repair-filter-status').value,labels={required:'Требуется ремонт',progress:'В ремонте',done:'Отремонтировано'};
    var rows=state.repairs.filter(function(r){return(!c||String(r.carId)===c)&&(!st||r.status===st)&&(!s||((r.car||'')+' '+(r.description||'')+' '+(r.items||[]).map(function(x){return x.name;}).join(' ')).toLowerCase().indexOf(s)>=0);}).sort(function(a,b){return(b.date||'').localeCompare(a.date||'');});
    $('repairs-empty').style.display=rows.length?'none':'block';
    $('repairs-body').innerHTML=rows.map(function(r){
      return '<tr tabindex="0" aria-label="Действия для ремонта от '+esc(fmtDate(r.date))+'" data-repair-id="'+r.id+'"><td>'+esc(fmtDate(r.date))+'</td><td><span class="repair-car-cell">'+carThumbnailHtml(r.carId)+'<span>'+esc(r.car)+'</span></span></td><td>'+esc(r.description)+'</td><td>'+(r.items||[]).length+'</td><td>'+fmtNum(repairTotal(r.items))+'</td><td>'+esc(labels[r.status]||labels.required)+'</td></tr>';
    }).join('');
  }
  $('repairs-body').addEventListener('click',function(e){
    var row=e.target.closest('tr[data-repair-id]');
    if(!row||e.target.closest('button,a,input,select,textarea,label'))return;
    openRowActionMenu('repair',row.dataset.repairId,e.clientX,e.clientY);
  });
  $('repairs-body').addEventListener('keydown',function(e){
    if(e.key!=='Enter'&&e.key!==' ')return;
    var row=e.target.closest('tr[data-repair-id]');if(!row)return;
    e.preventDefault();var rect=row.getBoundingClientRect();
    openRowActionMenu('repair',row.dataset.repairId,rect.left+Math.min(180,rect.width/2),rect.top+Math.min(24,rect.height/2));
  });

  function closeRepairDetails(){ $('repair-detail-overlay').classList.remove('show'); }
  function showRepairCarDetails(carId){
    var car=state.cars.find(function(c){return String(c.id)===String(carId);});
    if(!car)return;
    var records=state.repairs.filter(function(r){return String(r.carId)===String(carId);}).sort(function(a,b){return (b.date||'').localeCompare(a.date||'');});
    var statuses={required:'Требуется ремонт',progress:'В ремонте',done:'Отремонтировано'};
    var content=records.length?records.map(function(r){
      var items=(r.items||[]).map(function(x){return '<tr><td>'+esc(x.name||'')+'</td><td>'+fmtNum(x.qty)+'</td><td>'+fmtNum(x.price)+'</td><td>'+fmtNum((Number(x.qty)||0)*(Number(x.price)||0))+'</td></tr>';}).join('');
      return '<article class="repair-detail-record"><div class="repair-detail-meta"><b>'+esc(fmtDate(r.date))+'</b><span>'+esc(statuses[r.status]||statuses.required)+'</span></div><p class="repair-detail-description">'+esc(r.description||'Описание не указано').replace(/\n/g,'<br>')+'</p>'+
        (items?'<div class="table-wrap"><table class="repair-detail-table"><thead><tr><th>Позиция</th><th>Кол-во</th><th>Цена</th><th>Сумма</th></tr></thead><tbody>'+items+'</tbody></table></div>':'<p>Позиции не добавлены.</p>')+
        '<div class="repair-detail-total">Итого: <b>'+fmtNum(repairTotal(r.items))+'</b></div>'+(r.note?'<p class="repair-detail-note">Примечание: '+esc(r.note)+'</p>':'')+'</article>';
    }).join(''):'<p class="empty-state">По этому автомобилю пока нет записей о ремонте.</p>';
    $('repair-detail-title').innerHTML='Ремонты: '+(function(){var model=state.models.find(function(m){return String(m.id)===String(car.modelId);});return model&&model.image?'<img src="'+esc(model.image)+'" alt="" width="32" height="32" style="width:32px;height:32px;object-fit:contain;vertical-align:middle;margin-right:7px;">':'';})()+esc(car.name);
    $('repair-detail-content').innerHTML=content;
    $('repair-detail-overlay').classList.add('show');
  }

  function printBlankServiceAct() {
    var actOrg=state.organization||{};
    var executor=esc(actOrg.executor||'');
    var executorInn=esc(actOrg.executorInn||'');
    var contractNumber=esc(actOrg.contractNumber||'');
    var contractDateValue=actOrg.contractDate||'';
    var contractDateParts=contractDateValue.split('-');
    var months=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
    var contractDate=contractDateParts.length===3?'«'+contractDateParts[2]+'» '+months[Number(contractDateParts[1])-1]+' '+contractDateParts[0]+' года':(contractDateValue?esc(contractDateValue):'________________');
    var workRows = Array.from({length:7},function(){return '<tr><td></td><td></td><td></td><td></td></tr>';}).join('');
    var materialRows = Array.from({length:3},function(){return '<tr><td></td><td></td><td></td></tr>';}).join('');
    var doc = '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>Акт приёмки-сдачи услуг</title><style>'+
      '@page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{font:15px "Times New Roman",serif;color:#111;line-height:1.25;margin:0}.sheet{width:190mm;margin:0 auto}'+
      '.topline{width:88%;margin:0 auto 7mm;font-weight:normal;font-size:16px}.parties{width:88%;margin:0 auto 8mm;display:flex;justify-content:space-between;gap:8mm}.parties>div{width:50%}.act-title{text-align:center;font-size:21px;font-weight:normal;margin:0 0 6mm}.date-line,.order-line{text-align:center;font-size:17px;margin:0 0 5mm}.order-line{margin-bottom:7mm}'+
      'table{width:88%;margin-left:auto;margin-right:auto;border-collapse:collapse;table-layout:fixed}th,td{border:0.45px solid #aaa;padding:1.2mm 1.5mm;font-size:14px;line-height:1.15}th{text-align:center;font-weight:normal;height:9mm}td{height:6.5mm}.work-table th:nth-child(1){width:49%}.work-table th:nth-child(2){width:13%}.work-table th:nth-child(3){width:18%}.work-table th:nth-child(4){width:20%}.total-row td{height:7mm;font-weight:normal}.total-row td:first-child{text-align:right}.total-row td:last-child{text-align:center}.section-title{width:88%;margin:7mm auto 2mm;font-weight:normal}.materials-table th:nth-child(1){width:68%}.materials-table th:nth-child(2){width:16%}.materials-table th:nth-child(3){width:16%}.materials-table td{height:6.5mm}.car-line{margin:6mm auto 5mm;width:88%;font-size:16px}.sign-block{width:88%;margin:3mm auto;font-size:16px;line-height:1.5}.executor-sign{width:48mm;margin:2mm 0 0 44mm}.executor-sign .signature-caption{margin-left:0;width:48mm;font-size:10px}.sign-line{display:inline-block;min-width:48mm;border-bottom:1px solid #222;height:4mm;vertical-align:bottom}.signature-caption{text-align:center;font-size:14px;margin-left:44mm;width:48mm}.approve{margin-top:7mm}.stamp{width:88%;margin:4mm auto 0}@media screen{body{padding:8mm;background:#eee}.sheet{background:#fff;box-shadow:0 1px 8px #bbb}}@media print{html,body{width:190mm;margin:0;padding:0}.sheet{width:190mm;margin:0}.work-table tr,.materials-table tr{break-inside:avoid}}'+
      '</style></head><body><main class="sheet">'+
      '<div class="topline">Исполнитель '+(executor||'________________')+' ИНН '+(executorInn||'________________')+'</div>'+
      '<div class="parties"><div>Заказчик: '+esc(actOrg.name||'')+' ИНН '+esc(actOrg.inn||'')+'</div><div style="text-align:right">Договор № '+(contractNumber||'________')+' от '+contractDate+'</div></div>'+
      '<h1 class="act-title">АКТ приемки-сдачи услуг</h1>'+
      '<p class="date-line">от «____» __________________ 202__ года</p>'+
      '<p class="order-line">к Заказ-наряду № __________ от «____» __________________ 202__ года</p>'+
      '<table class="work-table"><thead><tr><th>Наименование работ, материалов Исполнителя</th><th>Кол-во</th><th>Цена (руб.) за единицу</th><th>Сумма (руб.) всего</th></tr></thead><tbody>'+workRows+'<tr class="total-row"><td colspan="3">ИТОГО выполнены работы и затрачены материалы, руб. НДС нет</td><td></td></tr></tbody></table>'+
      '<div class="section-title">Материалы Заказчика, переданные Исполнителю</div>'+
      '<table class="materials-table"><thead><tr><th>Наименование материалов</th><th>Количество, ед.</th><th>Установлены/возвращены</th></tr></thead><tbody>'+materialRows+'<tr><td></td><td></td><td></td></tr></tbody></table>'+
      '<p class="car-line">Автомобиль марка / госномер: _________________________/__________________________</p>'+
      '<div class="sign-block">«Работы выполнил» Исполнитель: '+executor+'<div class="executor-sign"><span class="sign-line"></span><div class="signature-caption">(подпись)</div></div></div>'+
      '<div class="sign-block">«Работы, автомобиль и материалы приняты»<br>Представитель Заказчика <span class="sign-line" style="min-width:90mm"></span><div class="signature-caption">(Ф.И.О., подпись)</div></div>'+
      '<div class="sign-block approve">«УТВЕРЖДАЮ» Заказчик: <span class="sign-line" style="min-width:90mm"></span><div class="signature-caption">(Ф.И.О., подпись)</div></div>'+
      '<div class="stamp">М.П.</div></main></body></html>';
    printHtmlInFrame(doc);
  }

  function printRepair(id) {
    var r = state.repairs.find(function(x){return String(x.id)===String(id);});
    if (!r) return;
    var car = state.cars.find(function(c){return String(c.id)===String(r.carId);});
    var driver = r.driver ? {name:r.driver} : (car && car.driverId != null ? state.drivers.find(function(d){return String(d.id)===String(car.driverId);}) : null);
    if (!driver) {
      var lastWaybill = state.waybills.filter(function(w){return String(w.carId)===String(r.carId) && w.driver;}).sort(function(a,b){return (b.date||'').localeCompare(a.date||'');})[0];
      if (lastWaybill) driver = {name:lastWaybill.driver};
    }
    var org = r.organizationSnapshot || state.organization || {};
    var organizationName = org.name || 'Наименование организации не указано в справочнике';
    var director = personShortName(org.director, 'dative') || 'ФИО генерального директора не указано';
    var driverName = driver && driver.name ? driver.name : 'Водитель не указан в справочнике';
    var driverGenitive = personShortName(driverName, 'genitive') || driverName;
    var driverShort = personShortName(driverName, 'nominative') || driverName;
    var total = repairTotal(r.items);
    var rows = (r.items||[]).map(function(x){
      return '<tr><td>'+esc(x.name)+'</td><td>'+fmtNum(x.qty)+'</td><td>'+fmtNum(x.price)+'</td><td>'+fmtNum(repairItemTotal(x))+'</td></tr>';
    }).join('');
    var doc = '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>Служебная записка</title><style>'+
      '@page{size:A4;margin:15mm}body{font:11.5px Arial;color:#111;line-height:1.35}.sheet{max-width:180mm;margin:auto}'+
      '.org-header{text-align:center;font-size:11px;line-height:1.4;margin:0 0 7mm}.org-header strong{font-size:13px}.org-header hr{border:0;border-top:1px solid #222;margin:6px 0 0}'+
      '.recipient{margin-left:auto;width:78%;line-height:1.55;text-align:right}h1{text-align:center;font-size:16px;margin:9mm 0}'+
      '.repair-memo-table{width:100%;border-collapse:collapse;margin:7mm 0}table{width:100%;border-collapse:collapse;margin:7mm 0}th,td{border:0.45px solid #aaa;padding:5px}th{text-align:center;background:#eee}'+
      '.total{text-align:right;font-size:14px;font-weight:bold;margin:7mm 0}.signatures{margin-top:22mm}'+
      '.signature{width:100%;text-align:left}.sign-row{display:flex;align-items:baseline;gap:8px;margin-top:5mm}.line{display:inline-block;flex:0 0 42mm;border-bottom:1px solid #222;height:0}'+
      '</style></head><body><div class="sheet">'+

      '<div class="org-header"><strong>'+esc(org.name||'')+'</strong><br>ОГРН: '+esc(org.ogrn||'')+'<br>ИНН/КПП: '+esc(org.inn||'')+'/'+esc(org.kpp||'')+'<br>Юридический адрес: '+esc(org.legalAddress||'')+'<br>Фактический адрес: '+esc(org.actualAddress||'')+'<br>Телефон: '+esc(org.phone||'')+'<br>Эл. почта: '+esc(org.email||'')+'<hr></div>'+
      '<div class="recipient">Генеральному директору '+esc(organizationName)+'<br>'+esc(director)+'<br><br>От водителя '+esc(driverGenitive)+'</div>'+
      '<h1>СЛУЖЕБНАЯ ЗАПИСКА<br>о необходимости ремонта автомобиля</h1>'+
      '<p>Дата: '+esc(fmtDate(r.date))+'<br>Автомобиль: <b>'+esc(r.car)+'</b></p>'+
      '<p><b>В связи с выявленной неисправностью автомобиля '+esc(r.car)+':</b><br><br>'+esc(r.description).replace(/\n/g,'<br>')+'</p>'+
      '<table class="repair-memo-table"><thead><tr><th>Запчасти / работы</th><th>Количество</th><th>Цена за ед.</th><th>Сумма</th></tr></thead><tbody>'+rows+'</tbody></table>'+
      '<div class="total">ИТОГО: '+fmtNum(total)+'</div>'+
      '<div class="signatures"><div class="signature">Водитель<br><div class="sign-row"><span class="line"></span><span>'+esc(driverShort)+'</span></div></div></div>'+
      '</div></body></html>';
    printHtmlInFrame(doc);
  }


  // ==== OCR-импорт путевых листов ====
  var importRecords=[];

  function loadImportRegions(key){
    try{return JSON.parse(localStorage.getItem(key||IMPORT_REGION_KEY)||'{}')||{};}catch(e){return {};}
  }
  var IMPORT_PROFILES_KEY='uchet_gsm_import_profiles_v1';
  var IMPORT_ACTIVE_PROFILE_KEY='uchet_gsm_import_profile_active_v1';
  var IMPORT_PROFILE_VERSION=2;
  function normalizeImportRegions(source){
    var normalized={};
    if(!source||typeof source!=='object'||Array.isArray(source))return normalized;
    importFieldDefs.forEach(function(field){
      var region=source[field.key];if(!region||typeof region!=='object')return;
      var x=Number(region.x),y=Number(region.y),w=Number(region.w),h=Number(region.h);
      if(![x,y,w,h].every(Number.isFinite)||x<0||y<0||w<=0||h<=0||x+w>1.001||y+h>1.001)return;
      normalized[field.key]={x:x,y:y,w:w,h:h};
    });
    return normalized;
  }
  var importProfiles={};
  try{
    var storedProfiles=JSON.parse(localStorage.getItem(IMPORT_PROFILES_KEY)||'{}');
    if(storedProfiles&&typeof storedProfiles==='object'&&!Array.isArray(storedProfiles))importProfiles=storedProfiles;
  }catch(e){importProfiles={};}
  if(!Object.keys(importProfiles).length)importProfiles={'Основной':{version:IMPORT_PROFILE_VERSION,regions:loadImportRegions(IMPORT_REGION_KEY)}};
  Object.keys(importProfiles).forEach(function(name){
    var profile=importProfiles[name],regions=profile&&profile.regions&&typeof profile.regions==='object'?profile.regions:profile;
    importProfiles[name]={version:IMPORT_PROFILE_VERSION,regions:normalizeImportRegions(regions)};
  });
  var activeImportProfile='Основной';
  try{activeImportProfile=localStorage.getItem(IMPORT_ACTIVE_PROFILE_KEY)||Object.keys(importProfiles)[0]||'Основной';}catch(e){}
  if(!importProfiles[activeImportProfile])activeImportProfile=Object.keys(importProfiles)[0]||'Основной';
  importRegions=Object.assign({},importProfiles[activeImportProfile].regions||{});
  function saveImportProfiles(){try{importRegions=normalizeImportRegions(importRegions);importProfiles[activeImportProfile]={version:IMPORT_PROFILE_VERSION,regions:importRegions};localStorage.setItem(IMPORT_PROFILES_KEY,JSON.stringify(importProfiles));localStorage.setItem(IMPORT_ACTIVE_PROFILE_KEY,activeImportProfile);localStorage.setItem(IMPORT_REGION_KEY,JSON.stringify(importRegions));return true;}catch(e){showToast('Не удалось сохранить профиль областей сканирования',true);return false;}}
  function saveImportRegions(){saveImportProfiles();}
  function renderImportProfiles(){var select=$('import-profile-select');if(!select)return;select.innerHTML=Object.keys(importProfiles).sort(function(a,b){return a.localeCompare(b,'ru');}).map(function(name){return '<option value="'+esc(name)+'">'+esc(name)+'</option>';}).join('');select.value=activeImportProfile;$('btn-import-profile-delete').disabled=Object.keys(importProfiles).length<=1;}

  function importRegionsComplete(){return importFieldDefs.every(function(f){var r=importRegions[f.key];return r&&r.w>0.005&&r.h>0.005;});}
  var importRegionLabels = {};
  var IMPORT_REGION_LABEL_KEY = 'uchet_gsm_import_region_labels_v1';
  try{importRegionLabels=JSON.parse(localStorage.getItem(IMPORT_REGION_LABEL_KEY)||'{}')||{};}catch(e){importRegionLabels={};}
  function saveImportRegionLabels(){try{localStorage.setItem(IMPORT_REGION_LABEL_KEY,JSON.stringify(importRegionLabels));return true;}catch(e){showToast('Не удалось сохранить расположение подписей областей',true);return false;}}
  function renderCalibration(){
    var panel=$('import-calibration'),stage=$('import-calibration-stage'),img=$('import-calibration-image');
    if(!panel||!stage||!img)return;
    panel.style.display=calibrationSrc?'block':'none';
    if(!calibrationSrc){$('btn-import-recognize').disabled=true;return;}
    if(img.src!==calibrationSrc)img.src=calibrationSrc;
    var tray=$('import-region-buttons');
    if(tray)tray.innerHTML=importFieldDefs.map(function(f){
      var done=!!(importRegions[f.key]&&importRegions[f.key].w>0.005&&importRegions[f.key].h>0.005);
      return '<button type="button" class="import-region-chip '+(done?'is-done':'')+(f.key===activeRegionField?' is-active':'')+'" draggable="true" data-region-field="'+f.key+'" title="Перетащите на скан, чтобы отметить область"><span class="import-region-grip">⠿</span><span>'+esc(f.label)+'</span><b>'+(done?'✓':'＋')+'</b></button>';
    }).join('');
    stage.querySelectorAll('.import-region-box,.import-region-label,.import-region-connectors').forEach(function(n){n.remove();});
    var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('class','import-region-connectors');svg.setAttribute('viewBox','0 0 1000 1000');svg.setAttribute('preserveAspectRatio','none');
    stage.appendChild(svg);
    importFieldDefs.forEach(function(f,index){
      var r=importRegions[f.key];if(!r)return;
      var box=document.createElement('div');box.className='import-region-box'+(f.key===activeRegionField?' is-active':'');box.dataset.regionField=f.key;
      box.style.left=(r.x*100)+'%';box.style.top=(r.y*100)+'%';box.style.width=(r.w*100)+'%';box.style.height=(r.h*100)+'%';
      box.innerHTML='<i class="import-region-resize" data-resize="1"></i>';stage.appendChild(box);
      var lp=importRegionLabels[f.key];
      if(!lp){lp={x:Math.min(.82,r.x+r.w+.025),y:Math.max(.005,Math.min(.95,r.y-.025))};}
      var label=document.createElement('div');label.className='import-region-label'+(f.key===activeRegionField?' is-active':'');label.dataset.regionLabel=f.key;
      label.style.left=(lp.x*100)+'%';label.style.top=(lp.y*100)+'%';label.textContent=f.label;stage.appendChild(label);
      var line=document.createElementNS('http://www.w3.org/2000/svg','line');
      line.setAttribute('x1',String((r.x+r.w/2)*1000));line.setAttribute('y1',String((r.y+r.h/2)*1000));
      line.setAttribute('x2',String((lp.x+.065)*1000));line.setAttribute('y2',String((lp.y+.018)*1000));
      line.setAttribute('class','import-region-connector'+(f.key===activeRegionField?' is-active':''));svg.appendChild(line);
    });
    var status=$('import-calibration-status');
    if(status)status.textContent=importRegionsComplete()?'Все области отмечены ✓. Изменения сохраняются автоматически. Подписи можно перемещать отдельно.':'Перетащите кнопки полей на скан. Рамки можно двигать и растягивать за угол; изменения сохраняются автоматически.';
    $('btn-import-recognize').disabled=!importRegionsComplete() || !$('import-files').files.length;
    stage.style.width=(calibrationZoom*100)+'%';
    var zoomValue=$('import-zoom-value');if(zoomValue)zoomValue.textContent=Math.round(calibrationZoom*100)+'%';
  }
  function calibrationPoint(e){var rect=$('import-calibration-image').getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),y:Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height))};}
  function bindCalibrationEvents(){
    var stage=$('import-calibration-stage');if(!stage||stage.dataset.bound)return;stage.dataset.bound='1';
    var viewport=$('import-calibration-viewport');
    if(viewport&&!viewport.dataset.wheelBound){
      viewport.dataset.wheelBound='1';
      viewport.addEventListener('wheel',function(e){
        if(!calibrationSrc)return;
        e.preventDefault();
        var oldZoom=calibrationZoom;
        var delta=e.deltaY;
        if(e.deltaMode===1)delta*=16;
        else if(e.deltaMode===2)delta*=viewport.clientHeight;
        if(Math.abs(delta)<1)return;
        var direction=delta<0?1:-1;
        var next=Math.max(.5,Math.min(3,Math.round((oldZoom+direction*.15)*100)/100));
        if(next===oldZoom)return;
        var rect=viewport.getBoundingClientRect();
        var anchorX=e.clientX-rect.left+viewport.scrollLeft;
        var anchorY=e.clientY-rect.top+viewport.scrollTop;
        calibrationZoom=next;
        renderCalibration();
        var ratio=next/oldZoom;
        viewport.scrollLeft=anchorX*ratio-(e.clientX-rect.left);
        viewport.scrollTop=anchorY*ratio-(e.clientY-rect.top);
      },{passive:false,capture:true});
    }
    stage.addEventListener('dragover',function(e){e.preventDefault();});
    stage.addEventListener('drop',function(e){
      e.preventDefault();
      var field=e.dataTransfer.getData('text/ocr-region-field')||activeRegionField;
      if(!importFieldDefs.some(function(f){return f.key===field;}))return;
      activeRegionField=field;
      var p=calibrationPoint(e),w=.18,h=.055;
      importRegions[field]={x:Math.max(0,Math.min(1-w,p.x-w/2)),y:Math.max(0,Math.min(1-h,p.y-h/2)),w:w,h:h};
      saveImportRegions();
      renderCalibration();
    });
    stage.addEventListener('pointerdown',function(e){
      var label=e.target.closest('.import-region-label');
      if(label){
        var field=label.dataset.regionLabel;activeRegionField=field;
        var lp=importRegionLabels[field]||{x:parseFloat(label.style.left)/100,y:parseFloat(label.style.top)/100};
        calibrationPointer={field:field,mode:'label',start:calibrationPoint(e),origin:{x:lp.x,y:lp.y}};
        stage.setPointerCapture(e.pointerId);renderCalibration();return;
      }
      var viewport=$('import-calibration-viewport');
      var box=e.target.closest('.import-region-box');
      // На свободной поверхности скана (включая SVG-линии поверх картинки)
      // левая кнопка перемещает лист. Рамки и подписи остаются перетаскиваемыми.
      if(e.button===0&&!box){
        calibrationPointer={mode:'pan',clientX:e.clientX,clientY:e.clientY,scrollLeft:viewport.scrollLeft,scrollTop:viewport.scrollTop};
        stage.setPointerCapture(e.pointerId);e.preventDefault();return;
      }
      var field=box?box.dataset.regionField:activeRegionField;if(box)activeRegionField=field;
      var p=calibrationPoint(e),r=importRegions[field],resizing=!!(box&&e.target.closest('[data-resize]'));
      if(box&&!resizing)calibrationPointer={field:field,mode:'move',start:p,origin:{x:r.x,y:r.y,w:r.w,h:r.h}};
      else if(box&&resizing)calibrationPointer={field:field,mode:'resize',start:p,origin:{x:r.x,y:r.y,w:r.w,h:r.h}};
      else return;
      stage.setPointerCapture(e.pointerId);renderCalibration();
    });
    var tray=$('import-region-buttons');
    if(tray&&!tray.dataset.bound){
      tray.dataset.bound='1';
      tray.addEventListener('dragstart',function(e){
        var chip=e.target.closest('[data-region-field]');if(!chip)return;
        activeRegionField=chip.dataset.regionField;
        e.dataTransfer.setData('text/ocr-region-field',activeRegionField);
        e.dataTransfer.effectAllowed='copy';
      });
      tray.addEventListener('click',function(e){
        var chip=e.target.closest('[data-region-field]');if(!chip)return;
        activeRegionField=chip.dataset.regionField;renderCalibration();
      });
    }
    stage.addEventListener('pointermove',function(e){
      if(!calibrationPointer)return;
      var d=calibrationPointer;
      if(d.mode==='pan'){
        var viewport=$('import-calibration-viewport');
        viewport.scrollLeft=d.scrollLeft-(e.clientX-d.clientX);
        viewport.scrollTop=d.scrollTop-(e.clientY-d.clientY);
        return;
      }
      var p=calibrationPoint(e),dx=p.x-d.start.x,dy=p.y-d.start.y;
      if(d.mode==='label')importRegionLabels[d.field]={x:Math.max(0,Math.min(.88,d.origin.x+dx)),y:Math.max(0,Math.min(.96,d.origin.y+dy))};
      else if(d.mode==='draw')importRegions[d.field]={x:Math.min(d.start.x,p.x),y:Math.min(d.start.y,p.y),w:Math.abs(dx),h:Math.abs(dy)};
      else if(d.mode==='move')importRegions[d.field]={x:Math.max(0,Math.min(1-d.origin.w,d.origin.x+dx)),y:Math.max(0,Math.min(1-d.origin.h,d.origin.y+dy)),w:d.origin.w,h:d.origin.h};
      else importRegions[d.field]={x:d.origin.x,y:d.origin.y,w:Math.max(.01,Math.min(1-d.origin.x,d.origin.w+dx)),h:Math.max(.01,Math.min(1-d.origin.y,d.origin.h+dy))};
      renderCalibration();
    });
    function stop(){if(calibrationPointer){calibrationPointer=null;saveImportRegions();saveImportRegionLabels();renderCalibration();}}
    stage.addEventListener('pointerup',stop);stage.addEventListener('pointercancel',stop);
  }
  async function prepareImportCalibration(){
    var files=Array.prototype.slice.call($('import-files').files||[]);
    if(!files.length){
      if(calibrationPreviewObjectUrl)URL.revokeObjectURL(calibrationPreviewObjectUrl);
      calibrationPreviewObjectUrl='';calibrationSrc='';renderCalibration();importStatus('',false);return;
    }
    try{
      importStatus('Загружаем изображение и подготавливаем предпросмотр…',true);
      await new Promise(function(resolve){requestAnimationFrame(function(){setTimeout(resolve,0);});});
      var file=files[0],preview;
      if(file.type==='application/pdf'||String(file.name||'').toLowerCase().endsWith('.pdf')){
        if(!window.pdfjsLib)throw new Error('Модуль PDF не загрузился. Проверьте подключение к интернету.');
        importStatus('Открываем PDF и загружаем первую страницу…',true);
        await new Promise(function(resolve){requestAnimationFrame(resolve);});
        pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        var pdf=await pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise;
        importStatus('Рендерим страницу 1 из '+pdf.numPages+' для настройки областей…',true);
        await new Promise(function(resolve){requestAnimationFrame(resolve);});
        var page=await pdf.getPage(1),vp=page.getViewport({scale:1.7}),canvas=document.createElement('canvas');
        canvas.width=vp.width;canvas.height=vp.height;
        await page.render({canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
        preview={src:canvas.toDataURL('image/jpeg',.88),objectUrl:false};
      }else{
        preview={src:URL.createObjectURL(file),objectUrl:true};
      }
      if(calibrationPreviewObjectUrl)URL.revokeObjectURL(calibrationPreviewObjectUrl);
      calibrationPreviewObjectUrl=preview.objectUrl?preview.src:'';
      calibrationSrc=preview.src;
      importStatus('Изображение загружено. Подготавливаем области…',true);
      renderCalibration();
      var image=$('import-calibration-image');
      if(image&&image.decode){try{await image.decode();}catch(ignore){}}
      if(!importRegionsComplete())$('import-calibration-status').textContent='Разметьте области на первом листе. Сохранённая разметка применяется автоматически, если формат бланка тот же.';
      importStatus('Скан готов — можно проверять и настраивать области.',false);
      if(importRegionsComplete())scrollImportSection('btn-import-recognize');
    }catch(e){
      importStatus('Не удалось показать первый лист: '+e.message,false);
    }
  }
  function cropImportRegion(src,region){
    return new Promise(function(resolve,reject){
      var img=new Image();img.onload=function(){
        var padX=Math.round(img.naturalWidth*region.w*.10),padY=Math.round(img.naturalHeight*region.h*.22);
        var x=Math.max(0,Math.floor(region.x*img.naturalWidth)-padX),y=Math.max(0,Math.floor(region.y*img.naturalHeight)-padY);
        var right=Math.min(img.naturalWidth,Math.ceil((region.x+region.w)*img.naturalWidth)+padX);
        var bottom=Math.min(img.naturalHeight,Math.ceil((region.y+region.h)*img.naturalHeight)+padY);
        var w=Math.max(1,right-x),h=Math.max(1,bottom-y);
        // Увеличиваем небольшие рукописные поля, чтобы детектор OCR видел символы.
        var scale=Math.min(5,Math.max(2,Math.ceil(180/Math.max(1,h))));
        var canvas=document.createElement('canvas');canvas.width=Math.max(1,w*scale);canvas.height=Math.max(1,h*scale);
        var ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
        ctx.drawImage(img,x,y,w,h,0,0,canvas.width,canvas.height);
        // Лёгкое повышение контраста без жёсткой бинаризации рукописных штрихов.
        var pixels=ctx.getImageData(0,0,canvas.width,canvas.height),data=pixels.data;
        for(var i=0;i<data.length;i+=4){var gray=(data[i]*.299+data[i+1]*.587+data[i+2]*.114);gray=Math.max(0,Math.min(255,(gray-128)*1.28+128));data[i]=data[i+1]=data[i+2]=gray;}
        ctx.putImageData(pixels,0,0);
        resolve(canvas.toDataURL('image/png'));
      };img.onerror=reject;img.src=src;
    });
  }
  function numericOcrVariants(src){
    return new Promise(function(resolve,reject){
      var img=new Image();img.onload=function(){
        var variants=[],w=img.naturalWidth,h=img.naturalHeight;
        [1.5,2.2].forEach(function(contrast,index){
          var pad=Math.max(24,Math.round(Math.min(w,h)*.18)),scale=2;
          var canvas=document.createElement('canvas');canvas.width=(w+pad*2)*scale;canvas.height=(h+pad*2)*scale;
          var ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
          ctx.drawImage(img,pad*scale,pad*scale,w*scale,h*scale);
          var pixels=ctx.getImageData(0,0,canvas.width,canvas.height),data=pixels.data;
          for(var i=0;i<data.length;i+=4){
            var gray=data[i]*.299+data[i+1]*.587+data[i+2]*.114;
            gray=Math.max(0,Math.min(255,(gray-150)*contrast+150));
            if(index===1)gray=gray<190?0:255;
            data[i]=data[i+1]=data[i+2]=gray;
          }
          ctx.putImageData(pixels,0,0);variants.push(canvas.toDataURL('image/png'));
        });
        resolve(variants);
      };img.onerror=reject;img.src=src;
    });
  }
  async function recognizeNumericVariant(src){
    var response=await fetchWithTimeout('http://127.0.0.1:8765/recognize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:src})},60000);
    var result=await response.json();if(!response.ok)throw new Error(result.detail||'Ошибка дополнительного распознавания чисел.');
    return (result.lines||[]).map(function(line){return {text:line.text,confidence:line.confidence};});
  }
  async function recognizeImportSheet(crops){
    var images=await Promise.all(crops.map(function(item){return new Promise(function(resolve,reject){
      var img=new Image();img.onload=function(){resolve({key:item.key,img:img});};img.onerror=reject;img.src=item.src;
    });}));
    var gap=24,width=Math.max.apply(null,images.map(function(x){return x.img.naturalWidth;}));
    var height=images.reduce(function(sum,x){return sum+x.img.naturalHeight;},0)+gap*(images.length-1);
    var canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    var ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
    var ranges=[],y=0;
    images.forEach(function(item){
      ctx.drawImage(item.img,0,y);
      ranges.push({key:item.key,top:y,bottom:y+item.img.naturalHeight});
      y+=item.img.naturalHeight+gap;
    });
    var response=await fetchWithTimeout('http://127.0.0.1:8765/recognize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:canvas.toDataURL('image/jpeg',.92)})},60000);
    var result=await response.json();if(!response.ok)throw new Error(result.detail||'Локальный OCR вернул ошибку.');
    var values={},fieldLines={},unassignedLines=[];
    importFieldDefs.forEach(function(field){values[field.key]='';fieldLines[field.key]=[];});
    (result.lines||[]).forEach(function(line){
      var box=line.box||line.points||[];
      if(!box.length){unassignedLines.push(line);return;}
      var centerY=box.reduce(function(sum,p){return sum+(Array.isArray(p)?Number(p[1])||0:Number(p.y)||0);},0)/box.length;
      var range=ranges.find(function(r){return centerY>=r.top&&centerY<=r.bottom;});
      if(range){
        values[range.key]+=(values[range.key]?' ':'')+line.text;
        fieldLines[range.key].push({text:line.text,confidence:line.confidence,box:box});
      }else unassignedLines.push(line);
    });
    // Отбрасываем соседние подписи «№» и «от», оставляя только полный номер.
    values.number=extractExactWaybillNumber(values.number);
    return {values:values,text:result.text||'',fieldLines:fieldLines,unassignedLines:unassignedLines};
  }
  function importGuessesFromRegions(values){
    var dm=String(values.date||'').match(/([0-3]?\d)[.\/-]([01]?\d)[.\/-](20\d{2})/);
    var car=matchOcrDictionaryValue(values.car,state.cars);
    var driver=matchOcrDictionaryValue(values.driver,state.drivers);
    var waybillNumber=String(values.number||'').trim();
    return {number:waybillNumber,date:dm?dm[3]+'-'+String(dm[2]).padStart(2,'0')+'-'+String(dm[1]).padStart(2,'0'):'',carId:car?String(car.id):'',driverId:driver?String(driver.id):'',odoStart:firstRecognizedNumber(values.odoStart),odoEnd:firstRecognizedNumber(values.odoEnd),fuelStart:firstRecognizedNumber(values.fuelStart),fuelIssued:firstRecognizedNumber(values.fuelIssued),fuelEnd:firstRecognizedNumber(values.fuelEnd),route:String(values.route||'').replace(/\s+/g,' ').trim()};
  }
  function importStatus(t,working){
    var el=$('import-progress');if(!el)return;
    var label=$('import-progress-label'),fill=$('import-progress-fill'),bar=$('import-progress-bar'),percent=$('import-progress-percent');
    var message=String(t||'');
    // Панель предназначена только для текущего процесса распознавания.
    // После завершения OCR (в том числе если при добавлении найдены дубликаты)
    // скрываем её: ошибки импорта остаются в карточках и уведомлении, но 0% не показываем.
    el.hidden=!working||!message;
    if(label)label.textContent=message;
    el.classList.toggle('is-working',!!working);
    el.classList.toggle('is-done',!working&&/^Готово:/.test(message));
    var pageMatch=message.match(/Страница\s*(\d+)\s*из\s*(\d+)/i);
    var doneMatch=message.match(/Обработано страниц:\s*(\d+)\s*из\s*(\d+)/i);
    var value=working?8:100;
    if(doneMatch)value=Math.min(99,Math.round(Number(doneMatch[1])/Math.max(1,Number(doneMatch[2]))*100));
    else if(pageMatch){
      var pageIndex=Number(pageMatch[1])-1,pageTotal=Math.max(1,Number(pageMatch[2]));
      var phase=/единое распознавание/i.test(message)?.72:/подготавливаем области/i.test(message)?.12:.35;
      value=Math.max(3,Math.min(98,Math.round((pageIndex+phase)/pageTotal*100)));
    }else if(/Подготовка файла/i.test(message))value=5;
    else if(/Подключаемся/i.test(message))value=2;
    if(!working&&!/^Готово:/.test(message))value=0;
    if(fill)fill.style.width=value+'%';
    if(percent)percent.textContent=value+'%';
    if(bar)bar.setAttribute('aria-valuenow',String(value));
  }
  function scrollImportSection(id){
    var target=$(id);if(!target)return;
    requestAnimationFrame(function(){
      target.scrollIntoView({behavior:'smooth',block:'start'});
    });
  }
  async function importPages(file){
    if(file.type==='application/pdf'||/\.pdf$/i.test(file.name)){
      if(!window.pdfjsLib)throw new Error('Модуль PDF не загрузился. Проверьте подключение к интернету.');
      pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      var pdf=await pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise,out=[];
      for(var n=1;n<=pdf.numPages;n++){
        var page=await pdf.getPage(n),vp=page.getViewport({scale:1.7}),canvas=document.createElement('canvas');
        canvas.width=vp.width;canvas.height=vp.height;
        await page.render({canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
        out.push({src:canvas.toDataURL('image/jpeg',.88),label:file.name+' — стр. '+n});
      }
      return out;
    }
    return [{src:URL.createObjectURL(file),label:file.name,objectUrl:true}];
  }
  function guessOdometerAfterOwnerMarker(text){
    var raw=String(text||'');
    // Маркер содержит адрес; его цифры не участвуют в поиске одометра.
    var marker=/ООО\s*[«"']?\s*ЕКДЛ[»"']?\s*[-—–]?\s*БУЙНАКСК\s*,?\s*УЛ\.?\s*ЛОМОНОСОВА\s*,?\s*111/i;
    var match=marker.exec(raw);
    if(!match)return {start:'',end:''};
    var tail=raw.slice(match.index+match[0].length);
    // OCR выдаёт каждое показание отдельной строкой. Не склеиваем соседние строки:
    // разница пробега и номера граф 7/8 не должны попадать в поля одометра.
    var values=[];
    tail.split(/\r?\n/).forEach(function(line){
      var cleaned=String(line||'').trim();
      if(!cleaned)return;
      var tokens=cleaned.match(/\d[\d\s.,]{2,}/g)||[];
      tokens.forEach(function(token){
        var value=token.replace(/[\s.,]/g,'');
        if(value.length>=4&&value.length<=7&&values.length<2)values.push(value);
      });
    });
    return values.length>=2?{start:values[0],end:values[1]}:{start:values[0]||'',end:''};
  }
  function importGuesses(text){
    var t=String(text||'').replace(/\s+/g,' '),d=t.match(/(?:от\s*)?([0-3]?\d)[.\-/]([01]?\d)[.\-/](20\d{2})/);
    var car=state.cars.find(function(x){return x.name&&t.toLowerCase().indexOf(x.name.toLowerCase())>=0;});
    var driver=state.drivers.find(function(x){return x.name&&t.toLowerCase().indexOf(x.name.toLowerCase())>=0;});
    var odo=guessOdometerAfterOwnerMarker(text);
    return {date:d?d[3]+'-'+String(d[2]).padStart(2,'0')+'-'+String(d[1]).padStart(2,'0'):'',carId:car?String(car.id):'',driverId:driver?String(driver.id):'',odoStart:odo.start,odoEnd:odo.end,fuelStart:'',fuelIssued:'',fuelEnd:'',route:''};
  }
  function renderImportRecords(){
    $('import-results').innerHTML=importRecords.map(function(r,i){
      var cars='<option value="">— выберите автомобиль —</option>'+state.cars.map(function(c){return '<option value="'+esc(c.id)+'" '+(String(r.carId)===String(c.id)?'selected':'')+'>'+esc(c.name)+'</option>';}).join('');
      var drivers='<option value="">— выберите водителя —</option>'+state.drivers.map(function(d){return '<option value="'+esc(d.id)+'" '+(String(r.driverId)===String(d.id)?'selected':'')+'>'+esc(d.name)+'</option>';}).join('');
      return '<article class="card import-page" data-import-index="'+i+'"><div class="import-source"><div class="import-record-head"><label><input type="checkbox" data-include checked> Импортировать</label><b>'+esc(r.label)+'</b></div><button type="button" class="import-image-toggle" aria-label="Увеличить скан"><img class="import-preview-image" src="'+esc(r.src)+'" alt="Скан бланка"></button><p class="import-warning">Сверьте рукописные цифры с оригиналом.</p><details><summary>Распознанный текст</summary><textarea readonly>'+esc(r.text)+'</textarea></details></div><div class="import-data"><h3>Проверьте данные</h3><div class="import-fields">'+
      '<label>№ путевого листа<input data-field="number" value="'+esc(r.number||'')+'" placeholder="ПЛ-2026-000001"></label><label>Дата<input type="date" data-field="date" value="'+esc(r.date)+'"></label><label>Автомобиль<select data-field="carId">'+cars+'</select></label><label>Водитель<select data-field="driverId">'+drivers+'</select></label>'+
      '<label>Одометр при выезде, км<input inputmode="decimal" data-field="odoStart" value="'+esc(r.odoStart)+'"></label><label>Одометр при возврате, км<input inputmode="decimal" data-field="odoEnd" value="'+esc(r.odoEnd)+'"></label>'+
      '<label>Остаток газа при выезде, л<input inputmode="decimal" data-field="fuelStart" value="'+esc(r.fuelStart)+'"></label><label>Выдано газа, л<input inputmode="decimal" data-field="fuelIssued" value="'+esc(r.fuelIssued)+'"></label><label>Остаток газа при возврате, л<input inputmode="decimal" data-field="fuelEnd" value="'+esc(r.fuelEnd)+'"></label><label class="wide">Маршрут / задание<input data-field="route" value="'+esc(r.route)+'"></label></div></div></article>';
    }).join('');
    $('import-results').querySelectorAll('.import-image-toggle').forEach(function(btn){
      btn.addEventListener('click',function(){
        var card=btn.closest('.import-page');
        var expanded=card.classList.toggle('image-expanded');
        btn.setAttribute('aria-label',expanded?'Свернуть скан':'Увеличить скан');
      });
    });
    $('import-confirm-wrap').style.display=importRecords.length?'block':'none';
  }
  async function fetchWithTimeout(url,options,timeoutMs){
    var controller=new AbortController(),timer=setTimeout(function(){controller.abort();},timeoutMs||30000);
    try{return await fetch(url,Object.assign({},options||{},{signal:controller.signal}));}
    catch(e){if(e&&e.name==='AbortError')throw new Error('Локальный OCR не ответил за '+Math.round((timeoutMs||30000)/1000)+' сек. Проверьте работу сервера и повторите попытку.');throw e;}
    finally{clearTimeout(timer);}
  }
  async function localOcrHealth(){
    try{
      var response=await fetchWithTimeout('http://127.0.0.1:8765/health',{method:'GET',cache:'no-store'},5000);
      if(!response.ok)return false;
      var data=await response.json();
      return !!data.ok;
    }catch(e){return false;}
  }
  async function imageToDataUrl(src){
    if(String(src).indexOf('data:')===0)return src;
    var response=await fetchWithTimeout(src,{},30000);
    var blob=await response.blob();
    return await new Promise(function(resolve,reject){
      var reader=new FileReader();
      reader.onload=function(){resolve(reader.result);};
      reader.onerror=reject;
      reader.readAsDataURL(blob);
    });
  }

  async function composeGeminiRegionSheet(crops){
    var images=await Promise.all(crops.map(function(item){return new Promise(function(resolve,reject){
      var img=new Image();img.onload=function(){resolve({key:item.key,img:img});};img.onerror=reject;img.src=item.src;
    });}));
    var side=24,labelHeight=54,gap=18;
    var width=Math.max.apply(null,images.map(function(x){return x.img.naturalWidth;}))+side*2;
    var height=side*2+images.reduce(function(sum,x){return sum+labelHeight+x.img.naturalHeight;},0)+gap*(images.length-1);
    var canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    var ctx=canvas.getContext('2d');ctx.fillStyle='#eef2f6';ctx.fillRect(0,0,width,height);
    var y=side;
    images.forEach(function(item,index){
      var field=importFieldDefs.find(function(def){return def.key===item.key;});
      var label=field?field.label:item.key;
      ctx.fillStyle='#dce8f2';ctx.fillRect(side,y,width-side*2,labelHeight);
      ctx.fillStyle='#17364f';ctx.font='bold 27px Arial, sans-serif';ctx.textBaseline='middle';
      ctx.fillText((index+1)+'. '+label,side+14,y+labelHeight/2,width-side*2-28);
      y+=labelHeight;
      ctx.fillStyle='#fff';ctx.fillRect(side,y,width-side*2,item.img.naturalHeight);
      ctx.drawImage(item.img,side,y);
      y+=item.img.naturalHeight+gap;
    });
    return canvas.toDataURL('image/jpeg',.94);
  }
  async function recognizeGeminiPage(src,onRetry){
    var payload=JSON.stringify({image:await imageToDataUrl(src)});
    var retryDelays=[2000,5000,10000],attempt=0;
    while(true){
      try{
        var response=await fetchWithTimeout('http://127.0.0.1:8765/gemini/recognize',{
          method:'POST',headers:{'Content-Type':'application/json'},body:payload
        },150000);
        var result=await response.json();
        if(!response.ok)throw new Error(result.detail||'Gemini API вернул HTTP '+response.status+'.');
        return result;
      }catch(error){
        var message=String(error&&error.message||error);
        var temporary=/(?:HTTP *(?:502|503|504)|UNAVAILABLE|high demand|temporarily unavailable)/i.test(message);
        if(!temporary||attempt>=retryDelays.length)throw error;
        var delay=retryDelays[attempt++];
        if(typeof onRetry==='function')onRetry(attempt,retryDelays.length,delay,message);
        await new Promise(function(resolve){setTimeout(resolve,delay);});
      }
    }
  }
  function setGeminiProgress(percent,label,waiting,done){
    var panel=$('gemini-progress'),bar=$('gemini-progress-bar'),fill=$('gemini-progress-fill'),value=Math.max(0,Math.min(100,Math.round(percent)));
    panel.hidden=false;
    $('gemini-progress-label').textContent=label||'Gemini';
    $('gemini-progress-percent').textContent=value+'%';
    fill.style.width=value+'%';
    bar.setAttribute('aria-valuenow',String(value));
    bar.classList.toggle('is-waiting',!!waiting);
    bar.classList.toggle('is-done',!!done);
  }
  async function testGeminiImport(){
    if(!window.confirm('Для распознавания выбранные и отмеченные области сканов будут отправлены во внешний сервис Google Gemini. Продолжить?'))return;
    var files=Array.prototype.slice.call($('import-files').files||[]);
    if(!files.length){showToast('Сначала выберите сканы или PDF',true);return;}
    if(!importRegionsComplete()){showToast('Сначала задайте области полей на первом листе',true);return;}
    saveImportRegions();
    var button=$('btn-gemini-test'),results=[],allPages=[],done=0;
    button.disabled=true;button.textContent='Подготавливаем области…';
    $('gemini-results').innerHTML='';
    importRecords=[];$('import-results').innerHTML='';$('import-confirm-wrap').style.display='none';
    setGeminiProgress(0,'Подготовка файлов',false,false);
    scrollImportSection('gemini-progress');
    try{
      for(var i=0;i<files.length;i++){
        setGeminiProgress(0,'Читаем файл '+(i+1)+' из '+files.length,false,false);
        var pages=await importPages(files[i]);
        pages.forEach(function(page){allPages.push(page);});
      }
      var total=allPages.length;
      if(!total)throw new Error('В выбранных файлах не найдено страниц.');
      for(var p=0;p<total;p++){
        var page=allPages[p],crops=[];
        setGeminiProgress((done/total)*100,'Страница '+(p+1)+' из '+total+': вырезаем области',false,false);
        for(var k=0;k<importFieldDefs.length;k++){
          var field=importFieldDefs[k];
          crops.push({key:field.key,src:await cropImportRegion(page.src,importRegions[field.key])});
          setGeminiProgress((done+(k+1)/importFieldDefs.length*0.18)/total*100,'Страница '+(p+1)+' из '+total+': подготовлено областей '+(k+1)+' из '+importFieldDefs.length,false,false);
        }
        var regionSheet=await composeGeminiRegionSheet(crops);
        setGeminiProgress((done+0.22)/total*100,'Страница '+(p+1)+' из '+total+': отправляем вырезки в Gemini',true,false);
        var result=await recognizeGeminiPage(regionSheet,function(retry,totalRetries,delay){
          setGeminiProgress((done+0.22)/total*100,'Страница '+(p+1)+' из '+total+': Google перегружен, повтор '+retry+' из '+totalRetries+' через '+(delay/1000)+' сек.',true,false);
        });
        var geminiData=result.data&&typeof result.data==='object'?result.data:{};
        var geminiDate=String(geminiData.date||'').trim();
        var isoDate=geminiDate.match(/^(20\d{2})-(\d{1,2})-(\d{1,2})$/);
        if(isoDate)geminiData.date=isoDate[1]+'-'+String(isoDate[2]).padStart(2,'0')+'-'+String(isoDate[3]).padStart(2,'0');
        else {
          var ruDate=geminiDate.match(/(\d{1,2})[.\/-](\d{1,2})[.\/-](20\d{2})/);
          if(ruDate)geminiData.date=ruDate[3]+'-'+String(ruDate[2]).padStart(2,'0')+'-'+String(ruDate[1]).padStart(2,'0');
        }
        // Номер распознаётся в одном общем запросе вместе с остальными полями.
        var geminiNumber=String(geminiData.number||'').trim();
        var mapped=importGuessesFromRegions({
          number:geminiNumber,date:String(geminiData.date||'').replace(/^(20\d{2})-(\d{2})-(\d{2})$/,'$3.$2.$1'),
          car:geminiData.car,driver:geminiData.driver,odoStart:geminiData.odoStart,odoEnd:geminiData.odoEnd,
          fuelStart:geminiData.fuelStart,fuelIssued:geminiData.fuelIssued,fuelEnd:geminiData.fuelEnd,route:geminiData.route
        });
        importRecords.push(Object.assign({label:page.label,src:page.src,text:(result.raw||JSON.stringify(geminiData,null,2)),ocrModel:'Google Gemini',source:'gemini'},mapped));
        done++;
        renderImportRecords();
        $('import-confirm-wrap').style.display=importRecords.length?'block':'none';
        if(done===1)scrollImportSection('import-results');
        setGeminiProgress(done/total*100,'Распознано страниц: '+done+' из '+total,false,done===total);
      }
      setGeminiProgress(100,'Готово: обработано страниц '+done,false,true);
    }catch(e){
      console.error(e);
      $('gemini-progress-label').textContent='Ошибка: '+(e.message||e);
      $('gemini-progress-bar').classList.remove('is-waiting');
      importStatus('Gemini: '+(e.message||e)+'. Загруженные файлы сохранены — можно запустить распознавание ещё раз.',false);
      showToast('Gemini не ответил. Сканы остались загружены.',true);
    }finally{
      button.disabled=!$('import-files').files.length;
      button.textContent='Эксперимент: Google Gemini';
    }
  }

  async function recognizeImportFiles(){
    var files=Array.prototype.slice.call($('import-files').files||[]);
    if(!files.length){showToast('Сначала выберите сканы или PDF',true);return;}
    if(!importRegionsComplete()){showToast('Сначала задайте области полей на первом листе',true);return;}
    saveImportRegions();
    var button=$('btn-import-recognize');importRecords=[];$('import-results').innerHTML='';$('import-confirm-wrap').style.display='none';
    button.disabled=true;button.textContent='Распознаём…';
    try{
      importStatus('Подключаемся к локальному OCR…',true);
      scrollImportSection('import-progress');
      await new Promise(function(resolve){requestAnimationFrame(resolve);});
      if(!await localOcrHealth())throw new Error('Локальный OCR не запущен. Запустите start.bat и повторите распознавание.');
      var totalPages=0,donePages=0;
      for(var i=0;i<files.length;i++){
        importStatus('Подготовка файла '+(i+1)+' из '+files.length+': '+files[i].name,true);await new Promise(function(resolve){requestAnimationFrame(resolve);});
        var pages=await importPages(files[i]);totalPages+=pages.length;
        for(var j=0;j<pages.length;j++){
          var values={},pageLabel=pages[j].label,crops=[];
          for(var k=0;k<importFieldDefs.length;k++){
            var field=importFieldDefs[k];importStatus('Страница '+(donePages+1)+' из '+totalPages+': подготавливаем области…',true);
            await new Promise(function(resolve){requestAnimationFrame(resolve);});
            crops.push({key:field.key,src:await cropImportRegion(pages[j].src,importRegions[field.key])});
          }
          importStatus('Страница '+(donePages+1)+' из '+totalPages+': единое распознавание всех областей…',true);
          var sheetResult=await recognizeImportSheet(crops);values=sheetResult.values;
          var cropMap={},numericAttempts={};crops.forEach(function(crop){cropMap[crop.key]=crop.src;});
          // Если базовый проход не нашёл цифры в газовых полях, пробуем два варианта
          // увеличения/контраста с белыми полями вокруг фрагмента.
          for(var nf of ['number','odoStart','odoEnd','fuelStart','fuelIssued','fuelEnd']){
            if(String(values[nf]||'').trim())continue;
            var sourceCrop=cropMap[nf];if(!sourceCrop)continue;
            numericAttempts[nf]=[];
            var variants=await numericOcrVariants(sourceCrop);
            for(var nv=0;nv<variants.length;nv++){
              try{
                var found=await recognizeNumericVariant(variants[nv]);
                numericAttempts[nf].push({variant:nv===0?'Увеличение + усиленный контраст':'Увеличение + чёрно-белый порог',lines:found});
                if(found.length){
                  if(nf==='number'){
                    var exactFound='';
                    found.some(function(x){exactFound=extractExactWaybillNumber(x.text);return !!exactFound;});
                    if(exactFound){values.number=exactFound;sheetResult.fieldLines.number=found;}
                  }else{
                    values[nf]=found.map(function(x){return x.text;}).join(' ');
                    sheetResult.fieldLines[nf]=found;
                    break;
                  }
                }
              }catch(variantError){numericAttempts[nf].push({variant:'Ошибка варианта '+(nv+1),error:variantError.message,lines:[]});}
            }
          }
          values.number=extractExactWaybillNumber(values.number);
          var fullText=importFieldDefs.map(function(f){return f.label+': '+(values[f.key]||'');}).join('\n');
          importRecords.push(Object.assign({label:pageLabel,src:pages[j].src,text:fullText,ocrModel:'PP-OCRv6 Medium Cyrillic',ocrDiagnostics:{fieldLines:sheetResult.fieldLines,unassignedLines:sheetResult.unassignedLines,numericAttempts:numericAttempts},ocrCrops:cropMap},importGuessesFromRegions(values)));
          donePages++;renderImportRecords();importStatus('Обработано страниц: '+donePages+' из '+totalPages+'. '+(donePages<totalPages?'Продолжаем…':'Завершаем…'),true);
          if(donePages===1)scrollImportSection('import-results');
        }
      }
      importStatus('Готово: '+importRecords.length+' страниц. Использованы заданные области полей и локальная модель PP-OCRv6. Проверьте данные перед импортом.',false);
    }catch(e){console.error(e);importStatus('Ошибка: '+(e.message||e),false);showToast('Локальное распознавание не выполнено',true);}
    finally{button.disabled=!importRegionsComplete();button.textContent='Распознать сканы';}
  }
  function commitImportRecords(){
    var added=0,errors=[];
    Array.prototype.slice.call($('import-results').querySelectorAll('[data-import-index]')).forEach(function(card){
      card.classList.remove('has-import-errors');
      var oldBox=card.querySelector('.import-card-errors');if(oldBox)oldBox.remove();
      card.querySelectorAll('[data-field]').forEach(function(el){el.classList.remove('import-field-error');});
      if(!card.querySelector('[data-include]').checked)return;
      var v={};card.querySelectorAll('[data-field]').forEach(function(el){v[el.dataset.field]=el.value.trim();});
      var record=importRecords[Number(card.dataset.importIndex)],label=record.label,problems=[],badFields=[];
      function problem(message,fields){problems.push(message);(fields||[]).forEach(function(key){if(badFields.indexOf(key)<0)badFields.push(key);});}
      if(!v.date)problem('Не указана дата.',['date']);
      if(!v.carId)problem('Не выбран автомобиль.',['carId']);
      if(!v.driverId)problem('Не выбран водитель.',['driverId']);
      if(!v.odoStart)problem('Не заполнен одометр при выезде.',['odoStart']);
      if(!v.odoEnd)problem('Не заполнен одометр при возврате.',['odoEnd']);
      if(!v.fuelStart)problem('Не указан остаток газа при выезде.',['fuelStart']);
      if(!v.fuelEnd)problem('Не указан остаток газа при возврате.',['fuelEnd']);
      var a=parseNum(v.odoStart),b=parseNum(v.odoEnd);
      if(v.odoStart&& !isFinite(a))problem('Одометр при выезде должен быть числом.',['odoStart']);
      if(v.odoEnd&& !isFinite(b))problem('Одометр при возврате должен быть числом.',['odoEnd']);
      if(isFinite(a)&&isFinite(b)&&b<a)problem('Одометр при возврате меньше показания при выезде.',['odoStart','odoEnd']);
      var car=state.cars.find(function(x){return String(x.id)===String(v.carId);}),driver=state.drivers.find(function(x){return String(x.id)===String(v.driverId);});
      if(v.carId&&!car)problem('Выбранный автомобиль не найден в справочнике.',['carId']);
      if(v.driverId&&!driver)problem('Выбранный водитель не найден в справочнике.',['driverId']);
      var exactImportNumber=String(v.number||'').trim();
      if(!/^ПЛ-\d{4}-\d{6}$/.test(exactImportNumber))problem('Нужен полный номер в точном виде: ПЛ-ГГГГ-000001. Номер не дополняется и не исправляется автоматически.',['number']);
      var printedRecord=exactImportNumber?state.waybills.find(function(w){return String(w.number||'')===exactImportNumber&&w.status==='printed';}):null;
      if(exactImportNumber&&!printedRecord&&state.waybills.some(function(w){return String(w.number||'')===exactImportNumber;}))problem('Путевой лист с таким полным номером уже заполнен или не является заготовкой.',['number']);
      if(!problems.length&&!printedRecord){
        var duplicate=state.waybills.find(function(w){return w.date===v.date&&String(w.carId)===String(car.id)&&Number(w.odoStart)===a&&Number(w.odoEnd)===b;});
        if(duplicate)problem('Дубликат: в журнале уже есть лист от '+fmtDate(duplicate.date)+' на автомобиль «'+duplicate.car+'» с одометром '+fmtNum(duplicate.odoStart)+'–'+fmtNum(duplicate.odoEnd)+' км.',['date','carId','odoStart','odoEnd']);
      }
      if(problems.length){
        card.classList.add('has-import-errors');
        badFields.forEach(function(key){var field=card.querySelector('[data-field="'+key+'"]');if(field)field.classList.add('import-field-error');});
        var box=document.createElement('div');box.className='import-card-errors';
        box.innerHTML='<b>Эту запись не удалось импортировать:</b><ul>'+problems.map(function(message){return '<li>'+esc(message)+'</li>';}).join('')+'</ul>';
        var heading=card.querySelector('.import-data h3');if(heading)heading.insertAdjacentElement('afterend',box);
        errors.push(label+': '+problems.join(' '));return;
      }
      var model=state.models.find(function(x){return String(x.id)===String(car.modelId);});
      if(printedRecord){
        printedRecord.date=v.date;printedRecord.carId=car.id;printedRecord.car=car.name;printedRecord.driverId=driver.id;printedRecord.driver=driver.name;printedRecord.modelName=model?model.name:'';printedRecord.odoStart=a;printedRecord.odoEnd=b;printedRecord.fuelStart=num(v.fuelStart);printedRecord.fuelIssued=num(v.fuelIssued);printedRecord.fuelEnd=num(v.fuelEnd);printedRecord.fuelNorm=model&&model.norm!=null?num(model.norm):0;printedRecord.route=v.route;printedRecord.note='Заполнен по скану';printedRecord.status='completed';
      }else{state.waybills.push({id:nextEntityId(),number:exactImportNumber,date:v.date,carId:car.id,car:car.name,driverId:driver.id,driver:driver.name,modelName:model?model.name:'',odoStart:a,odoEnd:b,fuelStart:num(v.fuelStart),fuelIssued:num(v.fuelIssued),fuelEnd:num(v.fuelEnd),fuelNorm:model&&model.norm!=null?num(model.norm):0,route:v.route,note:'',status:'completed',organizationSnapshot:JSON.parse(JSON.stringify(state.organization))});}
      added++;
    });
    if(added){if(!saveToStorage())return;renderList();showToast('Добавлено путевых листов: '+added);}
    if(errors.length){importStatus('Исправьте отмеченные записи:\n'+errors.join('\n'));showToast('Не импортированы только записи с ошибками. Причины указаны под каждой записью.',true);}
    else if(added){clearImportFiles();importStatus('Импорт завершён.');}
  }
  function clearImportFiles(){
    importRecords.forEach(function(r){if(r.objectUrl)URL.revokeObjectURL(r.src);});
    importRecords=[];$('import-results').innerHTML='';$('gemini-results').innerHTML='';$('btn-gemini-test').disabled=true;$('import-confirm-wrap').style.display='none';$('import-files').value='';$('import-file-list').textContent='Файлы не выбраны.';
    if(calibrationPreviewObjectUrl)URL.revokeObjectURL(calibrationPreviewObjectUrl);calibrationPreviewObjectUrl='';calibrationSrc='';renderCalibration();
  }

  // ==== привязка событий ====
  function bindEvents() {
    document.querySelectorAll('.tab-btn[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });

    // Экспериментальные темы: меняют только оформление и не затрагивают данные приложения.
    var themeToggle=$('theme-lab-toggle');
    var themePanel=$('theme-lab-panel');
    var themeClose=$('theme-lab-close');
    var themeChoices=document.querySelectorAll('[data-theme-choice]');
    var allowedPreviewThemes=["fluent","blue","graphite","green","sand","night","teal","lavender","ocean","burgundy","emerald","rose","plum","slate","mint","copper","arctic","cherry","sunset","cobalt","violet","crimson","olive","lemon","aqua","steel","mocha","coral","indigo","forest","ice","charcoal","gold","sky","magenta"];
    var savedPreviewTheme='fluent';
    try{savedPreviewTheme=localStorage.getItem('uchetGsmThemePreviewV1')||'fluent';}catch(e){}
    if(allowedPreviewThemes.indexOf(savedPreviewTheme)<0)savedPreviewTheme='fluent';
    function paintPreviewTheme(name){
      var theme=allowedPreviewThemes.indexOf(name)>=0?name:'fluent';
      document.body.setAttribute('data-theme',theme);
      themeChoices.forEach(function(choice){
        var selected=choice.getAttribute('data-theme-choice')===theme;
        choice.classList.toggle('active',selected);
        choice.setAttribute('aria-pressed',selected?'true':'false');
      });
      var classicButton=$('theme-classic-button');
      if(classicButton)classicButton.classList.toggle('active',theme==='fluent');
    }
    function commitPreviewTheme(name){
      var theme=allowedPreviewThemes.indexOf(name)>=0?name:'fluent';
      savedPreviewTheme=theme;
      paintPreviewTheme(theme);
      try{localStorage.setItem('uchetGsmThemePreviewV1',theme);}catch(e){}
    }
    paintPreviewTheme(savedPreviewTheme);
    var classicButton=$('theme-classic-button');
    if(classicButton)classicButton.addEventListener('click',function(){commitPreviewTheme('fluent');});
    if(themeToggle&&themePanel){
      themeToggle.addEventListener('click',function(){
        var open=themePanel.hidden;
        themePanel.hidden=!open;
        themeToggle.setAttribute('aria-expanded',open?'true':'false');
        if(!open)paintPreviewTheme(savedPreviewTheme);
      });
      if(themeClose)themeClose.addEventListener('click',function(){
        paintPreviewTheme(savedPreviewTheme);
        themePanel.hidden=true;themeToggle.setAttribute('aria-expanded','false');
      });
      themeChoices.forEach(function(choice){
        var themeName=choice.getAttribute('data-theme-choice');
        choice.addEventListener('pointerenter',function(){paintPreviewTheme(themeName);});
        choice.addEventListener('focus',function(){paintPreviewTheme(themeName);});
        choice.addEventListener('click',function(){commitPreviewTheme(themeName);});
      });
      themePanel.addEventListener('pointerleave',function(){paintPreviewTheme(savedPreviewTheme);});
      themePanel.addEventListener('focusout',function(){
        if(!themePanel.contains(document.activeElement))paintPreviewTheme(savedPreviewTheme);
      });
      document.addEventListener('keydown',function(e){
        if(e.key==='Escape'&&!themePanel.hidden){
          paintPreviewTheme(savedPreviewTheme);
          themePanel.hidden=true;themeToggle.setAttribute('aria-expanded','false');
        }
      });
    }

    var editor = $('screen-add');
    $('screen-list').insertBefore(editor, $('list-table-wrap'));
    editor.classList.add('inline-editor');
    editor.style.display = 'none';

    $('btn-add-list').addEventListener('click', function () {
      state.editingId = null;
      listEditorScrollY=null;
      $('form-title').textContent = 'Новая запись';
      clearForm();
      editor.style.display = 'flex';
      editor.classList.add('form-modal-open');
      refreshFormSelects();
      waybillFormSnapshot=waybillFormValues();
      setTimeout(function(){ $('f-date').focus(); }, 30);
    });

    $('btn-repair-new').addEventListener('click',function(){openRepairEditor(null);});$('repair-editor').addEventListener('click',function(e){if(e.target===$('repair-editor')&&confirmEditorClose('repair')){repairFormSnapshot='';$('repair-editor').style.display='none';$('repair-editor').classList.remove('modal-editor-open');state.editingRepairId=null;}});$('btn-repair-add-item').addEventListener('click',function(){addRepairItem();});$('btn-repair-save').addEventListener('click',saveRepair);$('btn-repair-cancel').addEventListener('click',function(){if(!confirmEditorClose('repair'))return;repairFormSnapshot='';state.editingRepairId=null;$('repair-editor').style.display='none';$('repair-editor').classList.remove('modal-editor-open');});
    $('repair-search').addEventListener('input',renderRepairs);
    $('repair-filter-status').addEventListener('change',renderRepairs);
    $('repair-filter-car').addEventListener('change',function(){renderRepairs();if(this.value)showRepairCarDetails(this.value);});
    bindCarDetailEvents();
    $('repair-detail-close').addEventListener('click',closeRepairDetails);
    $('repair-detail-overlay').addEventListener('click',function(e){if(e.target===this)closeRepairDetails();});
    document.addEventListener('keydown',function(e){if(e.key==='Escape'){closeRepairDetails();closeCarDetail();if($('repair-editor').classList.contains('modal-editor-open')&&confirmEditorClose('repair')){repairFormSnapshot='';$('repair-editor').style.display='none';$('repair-editor').classList.remove('modal-editor-open');state.editingRepairId=null;}if($('screen-add').classList.contains('form-modal-open')&&confirmEditorClose('waybill')){waybillFormSnapshot='';$('screen-add').style.display='none';$('screen-add').classList.remove('form-modal-open','inline-editor-open');state.editingId=null;}}});
    $('btn-backup-export').addEventListener('click',exportBackup);
    $('import-files').addEventListener('change',function(){$('btn-import-recognize').disabled=true;var fs=Array.prototype.slice.call(this.files||[]);$('import-file-list').textContent=fs.length?fs.map(function(x){return x.name+' ('+Math.round(x.size/1024)+' КБ)';}).join(' · '):'Файлы не выбраны.';$('btn-gemini-test').disabled=!fs.length;$('gemini-results').innerHTML='';prepareImportCalibration();});
         renderImportProfiles();
     $('import-profile-select').addEventListener('change',function(){
       saveImportProfiles();
       activeImportProfile=this.value;
       importRegions=Object.assign({},importProfiles[activeImportProfile].regions||{});
       localStorage.setItem(IMPORT_ACTIVE_PROFILE_KEY,activeImportProfile);
       renderCalibration();
     });
     $('btn-import-profile-save').addEventListener('click',function(){
       var name=$('import-profile-name').value.trim();
       if(!name){showToast('Введите название профиля бланка',true);return;}
       if(importProfiles[name]&&!window.confirm('Профиль «'+name+'» уже существует. Перезаписать его?'))return;
       importProfiles[name]={version:1,regions:Object.assign({},importRegions)};
       activeImportProfile=name;
       if(!saveImportProfiles())return;
       $('import-profile-name').value='';
       renderImportProfiles();
       showToast('Профиль «'+name+'» сохранён');
     });
     $('btn-import-profile-delete').addEventListener('click',function(){
       if(Object.keys(importProfiles).length<=1)return;
       var name=activeImportProfile;
       showConfirm('Удалить профиль','Удалить профиль «'+name+'»?','Удалить',function(){
         delete importProfiles[name];
         activeImportProfile=Object.keys(importProfiles)[0];
         importRegions=Object.assign({},importProfiles[activeImportProfile]||{});
         if(!saveImportProfiles())return;
         renderImportProfiles();
         renderCalibration();
       });
     });
     bindCalibrationEvents();
    $('btn-import-regions-reset').addEventListener('click',function(){importRegions={};importRegionLabels={};saveImportRegions();saveImportRegionLabels();renderCalibration();});
    $('import-zoom-in').addEventListener('click',function(){calibrationZoom=Math.min(3,Math.round((calibrationZoom+.25)*100)/100);renderCalibration();});
    $('import-zoom-out').addEventListener('click',function(){calibrationZoom=Math.max(.5,Math.round((calibrationZoom-.25)*100)/100);renderCalibration();});
    $('import-zoom-reset').addEventListener('click',function(){calibrationZoom=1;renderCalibration();});
    localOcrHealth().then(function(ok){var el=$('import-local-status');if(el){el.textContent=ok?'Локальный OCR подключён. Документы обрабатываются на этом компьютере.':'Локальный OCR не запущен. Откройте папку local-ocr, запустите start.bat и дождитесь значка сервиса в области уведомлений Windows.';el.className='import-local-status '+(ok?'is-ready':'is-offline');}});
    $('btn-import-recognize').addEventListener('click',recognizeImportFiles);
    $('btn-gemini-test').addEventListener('click',testGeminiImport);
    $('btn-import-clear').addEventListener('click',clearImportFiles);
    $('btn-import-commit').addEventListener('click',commitImportRecords);
    $('btn-backup-import').addEventListener('click',function(){$('backup-file').click();});
    $('backup-file').addEventListener('change',importBackup);
    $('filter-search').addEventListener('input', function () {
      state.filters.search = this.value;
      renderList();    });
    $('filter-from').addEventListener('change', function () {
      state.filters.from = this.value; renderList();
    });
    $('filter-to').addEventListener('change', function () {
      state.filters.to = this.value; renderList();
    });
    $('filter-month').addEventListener('change', function () {
      state.filters.month = this.value; renderList();
    });

    $('btn-print-list').addEventListener('click', function () { window.print(); });

    ['f-odoStart','f-odoEnd','f-fuelStart','f-fuelIssued','f-fuelEnd','f-fuelNorm'].forEach(function (id) {
      $(id).addEventListener('input', updateCalc);
    });

    $('f-car').addEventListener('change', function () {
      suggestFuelStart();
      var car = state.cars.find(function (c) { return String(c.id) === $('f-car').value; });
      if (car) {
        var model = state.models.find(function(m){return String(m.id)===String(car.modelId);});
        if (model && model.norm != null) $('f-fuelNorm').value = model.norm;
        if (car.driverId != null && state.drivers.some(function (d) { return String(d.id) === String(car.driverId); })) {
          $('f-driver').value = String(car.driverId);
        }
        updateCalc();
      }
    });

    // При создании нового путевого листа выбор водителя подставляет закреплённый за ним автомобиль.
    $('f-driver').addEventListener('change', function () {
      if (state.editingId != null) return;
      var driverId = $('f-driver').value;
      if (!driverId) return;
      var assignedCar = state.cars.find(function (car) {
        return car.driverId != null && String(car.driverId) === String(driverId);
      });
      if (!assignedCar) return;
      $('f-car').value = String(assignedCar.id);
      suggestFuelStart();
      var model = state.models.find(function (m) { return String(m.id) === String(assignedCar.modelId); });
      if (model && model.norm != null) $('f-fuelNorm').value = model.norm;
      updateCalc();
    });

    $('f-date').addEventListener('change', suggestFuelStart);

    $('btn-save').addEventListener('click', saveForm);
    var waybillBackdropPointerStarted=false;
    $('screen-add').addEventListener('pointerdown',function(e){waybillBackdropPointerStarted=e.target===$('screen-add');});
    $('screen-add').addEventListener('pointercancel',function(){waybillBackdropPointerStarted=false;});
    $('screen-add').addEventListener('click',function(e){var closeFromBackdrop=waybillBackdropPointerStarted&&e.target===$('screen-add');waybillBackdropPointerStarted=false;if(closeFromBackdrop&&confirmEditorClose('waybill')){waybillFormSnapshot='';$('screen-add').style.display='none';$('screen-add').classList.remove('form-modal-open','inline-editor-open');state.editingId=null;}});
    $('btn-cancel').addEventListener('click', function () {
      if(!confirmEditorClose('waybill'))return;
      waybillFormSnapshot='';
      state.editingId = null;
      listEditorScrollY=null;
      $('screen-add').classList.remove('inline-editor-open','form-modal-open');
      $('screen-add').style.display = 'none';
      switchTab('list');
    });

    $('btn-add-car').addEventListener('click', quickAddCar);
    $('btn-add-driver').addEventListener('click', quickAddDriver);

    $('btn-dict-car-add').addEventListener('click', addCarFromDict);
    $('btn-dict-model-add').addEventListener('click', addModelFromDict);
    $('btn-dict-driver-add').addEventListener('click', addDriverFromDict);
    $('btn-print-driver-waybills').addEventListener('click', printDriverWaybills);
    $('blank-waybill-car-search').addEventListener('input',filterWaybillCars);
    $('btn-waybill-cars-visible').addEventListener('click',function(){
      $('blank-waybill-cars').querySelectorAll('tr[data-car-row]').forEach(function(row){if(row.style.display!=='none'){var cb=row.querySelector('input[type="checkbox"]');if(cb)cb.checked=true;}});
      updateWaybillCarSelectionCount();
    });
    $('btn-waybill-cars-clear').addEventListener('click',function(){
      $('blank-waybill-cars').querySelectorAll('input[type="checkbox"]').forEach(function(cb){cb.checked=false;});
      updateWaybillCarSelectionCount();
    });
    $('blank-waybill-cars').addEventListener('change',function(e){if(e.target.matches('input[type="checkbox"]'))updateWaybillCarSelectionCount();});
    $('blank-waybill-copy-count').addEventListener('input',function(){var value=Math.floor(Number(this.value)||1);if(value>100)this.value='100';});
    $('blank-waybill-cars').addEventListener('click',function(e){
      var row=e.target.closest('tr[data-car-row]');
      if(!row||e.target.matches('input[type="checkbox"]'))return;
      var checkbox=row.querySelector('input[type="checkbox"]');
      if(!checkbox)return;
      checkbox.checked=!checkbox.checked;
      updateWaybillCarSelectionCount();
    });
    $('btn-print-service-act').addEventListener('click', printBlankServiceAct);


  }

  // ==== старт ====
  var storageNeedsMigration=loadFromStorage();
  var waybillNumbersNormalized=normalizeWaybillNumbers();
  if (storageNeedsMigration||waybillNumbersNormalized) saveToStorage();

  // Автосохранение реквизитов: обработчики назначаются напрямую существующим полям
  // сразу при запуске, а не во время перерисовки справочников.
  var organizationFieldMap = {
    'dict-org-name': 'name',
    'dict-org-director': 'director',
    'dict-org-chief': 'chief',
    'dict-org-ogrn': 'ogrn',
    'dict-org-inn': 'inn',
    'dict-org-kpp': 'kpp',
    'dict-org-legal-address': 'legalAddress',
    'dict-org-actual-address': 'actualAddress',
    'dict-org-phone': 'phone',
    'dict-org-email': 'email',
    'dict-org-route-default': 'routeDefault',
    'dict-act-executor': 'executor',
    'dict-act-executor-inn': 'executorInn',
    'dict-act-contract-number': 'contractNumber',
    'dict-act-contract-date': 'contractDate'
  };
  Object.keys(organizationFieldMap).forEach(function (fieldId) {
    var field = $(fieldId);
    if (!field) {
      console.error('Не найдено поле реквизитов:', fieldId);
      return;
    }
    function persistField(showNotification) {
      state.organization = createDefaultOrganization(state.organization);
      var key = organizationFieldMap[fieldId];
      state.organization[key] = field.type === 'date' ? field.value : field.value.trim();
      if(!saveToStorage())return;
      if (showNotification) showToast('Реквизиты сохранены');
    }
    field.addEventListener('input', function () { persistField(false); });
    field.addEventListener('change', function () { persistField(true); });
    field.addEventListener('blur', function () { persistField(false); });
  });

  nextEntityId();
  refreshFormSelects();
bindEvents();
  clearForm();
  renderList();
  renderDicts();

  // если нет данных — создадим примеры справочников, чтобы сразу было понятнее
  if (state.cars.length === 0 && state.drivers.length === 0 && state.waybills.length === 0) {
    // не создаём автоматически, но подскажем в пустом состоянии
  }
})();
