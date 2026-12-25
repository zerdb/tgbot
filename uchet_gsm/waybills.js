/* Чистые расчёты и правила жизненного цикла путевых листов. */
(function(global){
  'use strict';
  function calculate(waybill){
    var distance=(waybill.odoEnd||0)-(waybill.odoStart||0);
    var fuelFact=(waybill.fuelStart||0)+(waybill.fuelIssued||0)-(waybill.fuelEnd||0);
    var norm=waybill.fuelNorm||0;
    var fuelNormTotal=distance*norm/100;
    var fuelDiff=fuelFact-fuelNormTotal;
    return {distance:distance,fuelFact:fuelFact,fuelNormTotal:fuelNormTotal,fuelDiff:fuelDiff};
  }
  function statusLabel(status){return status==='printed'?'Заготовка':'Заполнен';}
  global.UchetGsmWaybills={calculate:calculate,statusLabel:statusLabel};
})(window);
