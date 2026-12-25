/* Единый механизм печати через скрытый iframe. */
(function(global){
  'use strict';
  function printHtmlInFrame(html, afterPrint){
    var frame=document.createElement('iframe');
    frame.setAttribute('aria-hidden','true');
    frame.tabIndex=-1;
    frame.style.position='fixed';
    frame.style.left='-10000px';
    frame.style.top='0';
    frame.style.width='1px';
    frame.style.height='1px';
    frame.style.border='0';
    frame.style.opacity='0';
    document.body.appendChild(frame);
    var win=frame.contentWindow;
    var finished=false;
    var started=false;
    function finish(){
      if(finished)return;
      finished=true;
      if(typeof afterPrint==='function'){
        try{afterPrint();}catch(error){setTimeout(function(){throw error;},0);}
      }
      setTimeout(function(){if(frame.parentNode)frame.parentNode.removeChild(frame);},500);
    }
    function startPrint(){
      if(started||finished)return;
      started=true;
      try{
        win.focus();
        win.print();
        finish();
      }catch(error){
        finish();
        console.error('Ошибка печати:',error);
      }
    }
    try{
      win.addEventListener('afterprint',finish,{once:true});
      frame.onload=startPrint;
      var doc=win.document;
      doc.open();
      doc.write(String(html||''));
      doc.close();
    }catch(error){
      finish();
      console.error('Не удалось подготовить документ к печати:',error);
    }
  }
  global.UchetGsmPrinting={printHtmlInFrame:printHtmlInFrame};
})(window);
