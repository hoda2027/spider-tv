'use strict';

const { getStore: netlifyGetStore } = require('@netlify/blobs');

const stores = new Map();

function getStore(storeName) {
  if (stores.has(storeName)) return stores.get(storeName);
  const store = netlifyGetStore({ name: storeName, consistency: 'eventual' });
  stores.set(storeName, store);
  return store;
}

module.exports = { getStore, usingNetlifyBlobs: true };
