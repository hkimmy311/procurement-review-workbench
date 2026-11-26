export function buyersVerified(rows,wanted){
 const expected=new Set(wanted.map(row=>row.sku));
 const actual=new Set(rows.map(row=>row.sku));
 return rows.length===wanted.length&&actual.size===expected.size&&rows.every(row=>expected.has(row.sku)&&row.buyer==='郑景月3');
}
