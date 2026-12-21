import {it, expect} from 'vitest';
import {planLoad, type LoadProduct} from '../src/services/delivery-load.js';

const fleet = [{vehicle_type:'bike',max_load_g:15000},{vehicle_type:'tum_tum',max_load_g:60000}];
const product: LoadProduct = {id:'x',delivery_class:'standard',default_weight_g:500,packed_weight_g:null,handling:null};
const plan = (qty:number, overrides:Partial<LoadProduct>={}) => planLoad([{qty,product:{...product,...overrides}}],fleet);

it('uses defaults and respects exact vehicle limits',()=>{
  expect(plan(30).vehicles).toEqual(['bike','tum_tum']);
  expect(plan(31).vehicles).toEqual(['tum_tum']);
  expect(plan(31,{packed_weight_g:100}).totalGrams).toBe(3100);
});
it('never splits individual units and handles bulk quantities without unit iteration',()=>{
  expect(plan(3,{packed_weight_g:31000}).trips).toBe(3);
  expect(plan(1,{packed_weight_g:61000}).status).toBe('manual_review');
  expect(plan(1200000).trips).toBe(10000);
});
it('rejects missing information instead of using a fallback for special goods',()=>{
  expect(()=>plan(1,{delivery_class:'weight_based'})).toThrow();
  expect(()=>plan(1,{delivery_class:'special',packed_weight_g:500})).toThrow();
  expect(()=>plan(1,{handling:'fragile'})).toThrow();
});
