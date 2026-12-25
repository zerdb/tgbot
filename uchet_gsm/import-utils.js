/* Чистые функции распознавания и сопоставления OCR-значений. */
(function(global){
  'use strict';
  function extractExactWaybillNumber(value){
    var match=String(value||'').toUpperCase().match(/ПЛ-\d{4}-\d{6}/);
    return match?match[0]:'';
  }
  function normalizeOcrText(value){
    return String(value||'').toLocaleLowerCase('ru').replace(/ё/g,'е')
      .replace(/[\s\u00a0]+/g,'').replace(/[.,;:№#()\[\]{}«»"'’_\-–—/\\]/g,'')
      .replace(/[^a-zа-я0-9]/gi,'');
  }
  function matchOcrDictionaryValue(text,items){
    var raw=normalizeOcrText(text);if(!raw)return null;
    var best=null,bestScore=0;
    (items||[]).forEach(function(item){
      var name=normalizeOcrText(item.name||'');if(!name)return;
      if(raw.indexOf(name)>=0||name.indexOf(raw)>=0){var score=Math.min(raw.length,name.length)/Math.max(raw.length,name.length);if(score>bestScore){best=item;bestScore=score;}return;}
      var tokens=String(item.name||'').toLocaleLowerCase('ru').replace(/ё/g,'е').split(/[^a-zа-я0-9]+/i).filter(function(t){return t.length>=2;});
      var normalizedTokens=tokens.map(normalizeOcrText).filter(Boolean);
      var plateHit=normalizedTokens.some(function(t){
        if(t.length<7)return false;
        if(raw.indexOf(t)>=0)return true;
        for(var offset=0;offset<=raw.length-t.length;offset++){
          var candidate=raw.slice(offset,offset+t.length),differences=0;
          for(var j=0;j<t.length;j++){
            var a=candidate.charAt(j),b=t.charAt(j);
            if(a===b)continue;
            if((a==='0'&&b==='о')||(a==='о'&&b==='0'))continue;
            differences++;
            if(differences>1)break;
          }
          if(differences<=1)return true;
        }
        return false;
      });
      if(plateHit){best=item;bestScore=2;return;}
      var hits=normalizedTokens.filter(function(t){return raw.indexOf(t)>=0;}).length;
      var score=normalizedTokens.length?hits/normalizedTokens.length:0;
      if(score>bestScore&&score>=0.6){best=item;bestScore=score;}
    });
    return best;
  }
  function firstRecognizedNumber(value){
    var raw=String(value||'').replace(/[Оо]/g,'0').replace(/[Зз]/g,'3').replace(/[Бб]/g,'6').replace(/[,.]/g,'.');
    var matches=raw.match(/\d+(?:[\s.]\d+)?/g)||[];
    for(var i=0;i<matches.length;i++){var digits=matches[i].replace(/\D/g,'');if(digits.length>=1&&digits.length<=7)return digits;}
    return '';
  }
  global.UchetGsmImportUtils={extractExactWaybillNumber:extractExactWaybillNumber,normalizeOcrText:normalizeOcrText,matchOcrDictionaryValue:matchOcrDictionaryValue,firstRecognizedNumber:firstRecognizedNumber};
})(window);
