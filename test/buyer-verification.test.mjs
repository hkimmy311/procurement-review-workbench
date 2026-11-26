import test from 'node:test';
import assert from 'node:assert/strict';
import {buyersVerified} from '../automation/saihe/verification.mjs';
test('采购员回读必须覆盖完整SKU集合，空表、部分、重复、错误采购员均失败',()=>{
 const wanted=[{sku:'1'},{sku:'2'}];
 const good=[{sku:'2',buyer:'郑景月3'},{sku:'1',buyer:'郑景月3'}];
 assert.equal(buyersVerified(good,wanted),true);
 for(const rows of [[],good.slice(1),[good[0],good[0]],[...good,{sku:'3',buyer:'郑景月3'}],[good[0],{sku:'1',buyer:'郭绍彬'}]])assert.equal(buyersVerified(rows,wanted),false);
});
