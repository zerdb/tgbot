/* Утилиты хранения, миграции и идентификаторов для Учёта автопарка. */
(function(global){
  'use strict';
  function createDefaultOrganization(source){
    var result={
      name:'ООО «Единая клинико-диагностическая лаборатория»',
      director:'',chief:'',ogrn:'1150571001932',inn:'0571006247',kpp:'054301001',
      legalAddress:'368220, Республика Дагестан, г. Буйнакск, ул. Ломоносова, д. 111',
      actualAddress:'368220, Республика Дагестан, г. Буйнакск, ул. Ломоносова, д. 111',
      phone:'8 (8722) 561-560',email:'ekdllab@mail.ru',
      routeDefault:'ООО «ЕКДЛ» — БУЙНАКСК, УЛ. ЛОМОНОСОВА, 111',
      executor:'',executorInn:'',contractNumber:'',contractDate:''
    };
    if(source&&typeof source==='object'){
      Object.keys(result).forEach(function(key){
        if(typeof source[key]==='string')result[key]=source[key];
      });
    }
    return result;
  }
  function isValidDate(value){
    if(typeof value!=='string')return false;
    var match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if(!match)return false;
    var date=new Date(Number(match[1]),Number(match[2])-1,Number(match[3]));
    return date.getFullYear()===Number(match[1])&&date.getMonth()===Number(match[2])-1&&date.getDate()===Number(match[3]);
  }
  function isValidId(value){
    return (typeof value==='number'&&Number.isSafeInteger(value)&&value>0)||
      (typeof value==='string'&&/^\d+$/.test(value)&&Number(value)>0&&Number.isSafeInteger(Number(value)));
  }
  function migratePayload(payload){
    if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('Структура данных не является объектом.');
    var originalPayload=JSON.stringify(payload);
    var sourceVersion=Number(payload.schemaVersion||payload.version||1);
    if(!Number.isFinite(sourceVersion)||sourceVersion<1)sourceVersion=1;
    if(sourceVersion>4)throw new Error('Версия данных '+sourceVersion+' новее поддерживаемой версии 4. Обновите программу.');
    var result=Object.assign({},payload);
    ['waybills','repairs','cars','models','drivers','reminders'].forEach(function(key){
      if(!Array.isArray(result[key]))result[key]=[];
      else result[key]=result[key].map(function(item){return item&&typeof item==='object'&&!Array.isArray(item)?Object.assign({},item):item;});
    });
    result.waybills.forEach(function(item){
      if(!item||typeof item!=='object')return;
      if(item.status!=='printed'&&item.status!=='completed')item.status='completed';
      if(item.car==null)item.car='';
      if(item.driver==null)item.driver='';
      if(item.route==null)item.route='';
      if(item.note==null)item.note='';
    });
    if(!result.waybillCounters||typeof result.waybillCounters!=='object'||Array.isArray(result.waybillCounters))result.waybillCounters={};
    result.organization=createDefaultOrganization(result.organization);
    result.schemaVersion=4;
    return {data:result,changed:sourceVersion<4||JSON.stringify(result)!==originalPayload,fromVersion:sourceVersion};
  }
  function createIdGenerator(getState){
    var lastGeneratedId=0;
    return function(){
      var state=getState(),maxExisting=0,ids=new Set();
      [state.waybills,state.repairs,state.cars,state.models,state.drivers,state.reminders].forEach(function(list){
        (list||[]).forEach(function(item){
          var n=Number(item&&item.id);
          if(isFinite(n)&&n>maxExisting)maxExisting=n;
          ids.add(String(item&&item.id));
        });
      });
      var candidate=Math.max(lastGeneratedId+1,Date.now()*1000,maxExisting+1)+Math.floor(Math.random()*1000);
      while(ids.has(String(candidate)))candidate++;
      lastGeneratedId=candidate;
      return candidate;
    };
  }
  global.UchetGsmStorage={
    createDefaultOrganization:createDefaultOrganization,
    migratePayload:migratePayload,
    isValidDate:isValidDate,
    isValidId:isValidId,
    createIdGenerator:createIdGenerator
  };
})(window);
