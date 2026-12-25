/* Расчёты и форматирование данных о ремонтах. */
(function(global){
  'use strict';
  function itemTotal(item){var qty=Number(String(item&&item.qty!=null?item.qty:0).replace(',','.'));var price=Number(String(item&&item.price!=null?item.price:0).replace(',','.'));return (isFinite(qty)?qty:0)*(isFinite(price)?price:0);}
  function total(items){return (items||[]).reduce(function(sum,item){return sum+itemTotal(item);},0);}
  function personShortName(fullName,caseName){
    var parts=String(fullName||'').trim().split(/\s+/).filter(Boolean);
    if(!parts.length)return '';
    var surname=parts[0],lower=surname.toLowerCase(),inflected=surname;
    if(caseName==='dative'){
      if(/(ов|ев|ёв|ин|ын)$/i.test(lower))inflected=surname+'у';
      else if(/(ский|цкий)$/i.test(lower))inflected=surname.slice(0,-2)+'ому';
      else if(/[бвгджзйклмнпрстфхцчшщ]$/i.test(lower))inflected=surname+'у';
      else if(/ия$/i.test(lower))inflected=surname.slice(0,-1)+'и';
      else if(/а$/i.test(lower)||/я$/i.test(lower))inflected=surname.slice(0,-1)+'е';
    }else if(caseName==='genitive'){
      if(/(ов|ев|ёв|ин|ын)$/i.test(lower))inflected=surname+'а';
      else if(/(ский|цкий)$/i.test(lower))inflected=surname.slice(0,-2)+'ого';
      else if(/[бвгджзйклмнпрстфхцчшщ]$/i.test(lower))inflected=surname+'а';
      else if(/ия$/i.test(lower))inflected=surname.slice(0,-1)+'и';
      else if(/а$/i.test(lower))inflected=surname.slice(0,-1)+'ы';
      else if(/я$/i.test(lower))inflected=surname.slice(0,-1)+'и';
    }
    var initials=parts.slice(1).map(function(part){return part.charAt(0).toUpperCase()+'.';}).join('');
    return inflected+(initials?' '+initials:'');
  }
  global.UchetGsmRepairs={itemTotal:itemTotal,total:total,personShortName:personShortName};
})(window);
