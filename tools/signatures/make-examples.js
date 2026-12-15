#!/usr/bin/env node
//
// Makes the worked examples on source/signatures.html: signs example document Bundles with the
// development key in this folder (the IG publisher's default signing key - its private key is
// published, so these signatures prove nothing about who made them), and writes into the page,
// between its <!-- generated:NAME --> and <!-- /generated:NAME --> markers, the signed Bundles
// and each stage a verifier goes through: the JWS, its header, the payload rebuilt from the
// Bundle, and its base64url encoding. Everything shown comes from the one run, so it all agrees.
//
//   node tools/signatures/make-examples.js [folder for the signed Bundles, e.g. fhir-test-cases validator/signatures]
//
// No dependencies but Node (18+). ECDSA signatures are randomised, so each run gives different
// signature values (and everything else the same).
//
// The rules followed are the page's: an embedded signature is a Provenance entry targeting "#/";
// the payload is the Bundle in canonical JSON (RFC 8785), as #document has it (no Bundle.id or
// Bundle.meta), without the entries holding signing Provenances; several targets are signed as
// a JSON array, in target order; the JWS is detached, and Signature.data is its base64.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const PAGE = path.join(HERE, '..', '..', 'source', 'signatures.html');
const CERT_PEM = fs.readFileSync(path.join(HERE, 'dev-signing-cert.pem'), 'utf8');
const KEY_PEM = fs.readFileSync(path.join(HERE, 'dev-signing-key.pem'), 'utf8');
const cert = new crypto.X509Certificate(CERT_PEM);
const privateKey = crypto.createPrivateKey(KEY_PEM);

// the signer, as the certificate names it (RFC 4514 order)
const SUBJECT = 'OU=IG Publisher,L=Ann Arbor,CN=hl7.org,O=HL7,ST=Michigan,C=us';
const ASTM = 'urn:iso-astm:E1762-95:2013';
const CANON = 'http://hl7.org/fhir/canonicalization/json#document';
const TARGET_FORMAT = `application/fhir+json; canonicalization="${CANON}"`;
// fixed times, so that only the signature values change from run to run
const SIGNED = '2026-12-09T06:30:00Z';
const COUNTER_SIGNED = '2026-12-09T06:45:00Z';

// ---- canonical JSON (RFC 8785) ----

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const names = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return '{' + names.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

const isSigningProvenance = (r) => r && r.resourceType === 'Provenance' && (r.target || []).some(t => t.reference === '#/');

/** The Bundle as signed (#document): no id or meta, and no entries holding signing Provenances */
function documentToSign(bundle) {
  const doc = { ...bundle };
  delete doc.id;
  delete doc.meta;
  doc.entry = bundle.entry.filter(e => !isSigningProvenance(e.resource));
  return doc;
}

/** What a signing Provenance's signature covers: its targets, as an array when there are several */
function payloadOf(bundle, provenance) {
  const items = provenance.target.map(t => {
    if (t.reference === '#/') {
      return documentToSign(bundle);
    }
    const entry = bundle.entry.find(e => e.fullUrl === t.reference);
    if (!entry) {
      throw new Error(`target ${t.reference} is not in the Bundle`);
    }
    return entry.resource;
  });
  return canonicalJson(items.length === 1 ? items[0] : items);
}

// ---- signing ----

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');

function signingProvenance(id, targets, when, purpose) {
  return {
    fullUrl: `urn:uuid:${id}`,
    resource: {
      resourceType: 'Provenance',
      id,
      target: targets.map(reference => ({ reference })),
      occurredDateTime: when,
      agent: [{
        type: { coding: [{ system: ASTM, code: purpose.code, display: purpose.display }] },
        // the signer, named as the certificate's subject (see the JWS rules: agent.who matches the certificate)
        who: { identifier: { system: 'http://example.org/certificates', value: SUBJECT } }
      }],
      signature: [{ targetFormat: TARGET_FORMAT, sigFormat: 'application/jose', data: null }]
    }
  };
}

/** Sign a Provenance that is in the Bundle; returns each stage, for the page */
function sign(bundle, entry, purpose) {
  const provenance = entry.resource;
  const header = {
    typ: 'JOSE',
    alg: 'ES256',
    x5c: [cert.raw.toString('base64')],
    sigT: provenance.occurredDateTime,
    srCms: [{ commId: { id: `urn:oid:${purpose.code}`, desc: purpose.display } }],
    canon: CANON
  };
  const h = b64url(JSON.stringify(header));
  const payload = payloadOf(bundle, provenance);
  const input = `${h}.${b64url(payload)}`;
  const signature = crypto.sign('sha256', Buffer.from(input, 'ascii'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  const jws = `${h}..${signature.toString('base64url')}`;
  if (!crypto.verify('sha256', Buffer.from(input, 'ascii'), { key: cert.publicKey, dsaEncoding: 'ieee-p1363' }, signature)) {
    throw new Error('the signature does not verify');
  }
  provenance.signature[0].data = Buffer.from(jws, 'ascii').toString('base64');
  return { header, payload, payloadB64: b64url(payload), jws };
}

// ---- the examples ----

const AUTHOR = { code: '1.2.840.10065.1.12.1.1', display: 'Author\'s Signature' };
const VERIFIER = { code: '1.2.840.10065.1.12.1.5', display: 'Verification Signature' };

function exampleDocument() {
  return {
    resourceType: 'Bundle',
    id: 'signed-document',
    meta: { lastUpdated: '2026-12-09T06:35:00Z' },
    identifier: { system: 'urn:ietf:rfc:3986', value: 'urn:uuid:4f5b3c8e-2d61-4a7e-9a40-6c1f2e9d8b71' },
    type: 'document',
    timestamp: '2026-12-09T06:20:00Z',
    entry: [{
      fullUrl: 'urn:uuid:9e1a7c52-3b84-4f0d-8c26-5d7e4a9b1f03',
      resource: {
        resourceType: 'Composition',
        id: '9e1a7c52-3b84-4f0d-8c26-5d7e4a9b1f03',
        text: { status: 'generated', div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>Weight for Jane Smith: <b>70.5 kg</b></p></div>' },
        status: 'final',
        type: { coding: [{ system: 'http://loinc.org', code: '11488-4', display: 'Consult note' }] },
        subject: [{ reference: 'urn:uuid:2c7f0b14-6a93-4e5d-b8f1-0a3d9c6e7b25' }],
        date: '2026-12-09T06:20:00Z',
        author: [{ reference: 'urn:uuid:7d3e9f60-1c42-4b8a-a5e7-3f9b0d2c6a18' }],
        title: 'Weight',
        section: [{
          title: 'Observations',
          text: { status: 'generated', div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>Body weight 70.5 kg</p></div>' },
          entry: [{ reference: 'urn:uuid:b8c4e2a7-5f19-4d36-9e0b-7a1c3f5d2e94' }]
        }]
      }
    }, {
      fullUrl: 'urn:uuid:2c7f0b14-6a93-4e5d-b8f1-0a3d9c6e7b25',
      resource: { resourceType: 'Patient', id: '2c7f0b14-6a93-4e5d-b8f1-0a3d9c6e7b25', name: [{ family: 'Smith', given: ['Jane'] }] }
    }, {
      fullUrl: 'urn:uuid:7d3e9f60-1c42-4b8a-a5e7-3f9b0d2c6a18',
      resource: { resourceType: 'Organization', id: '7d3e9f60-1c42-4b8a-a5e7-3f9b0d2c6a18', name: 'HL7' }
    }, {
      fullUrl: 'urn:uuid:b8c4e2a7-5f19-4d36-9e0b-7a1c3f5d2e94',
      resource: {
        resourceType: 'Observation',
        id: 'b8c4e2a7-5f19-4d36-9e0b-7a1c3f5d2e94',
        status: 'final',
        category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs', display: 'Vital Signs' }] }],
        code: { coding: [{ system: 'http://loinc.org', code: '29463-7', display: 'Body weight' }] },
        subject: { reference: 'urn:uuid:2c7f0b14-6a93-4e5d-b8f1-0a3d9c6e7b25' },
        effectiveDateTime: '2026-12-09T06:00:00Z',
        valueQuantity: { value: 70.5, unit: 'kg', system: 'http://unitsofmeasure.org', code: 'kg' }
      }
    }]
  };
}

const PROV1 = '3a6d1e8f-0b27-4c95-a4d3-8e2f6b9c0a17';
const PROV2 = 'e5f2a9c3-7d18-4b60-9f4e-1c8a3d7b2e05';

// 1. the author signs the document
const signed = exampleDocument();
const prov1 = signingProvenance(PROV1, ['#/'], SIGNED, AUTHOR);
signed.entry.push(prov1);
const ex1 = sign(signed, prov1, AUTHOR);

// 2. then a verifier counter-signs: the document, and the author's signature
const counterSigned = JSON.parse(JSON.stringify(signed));
const prov2 = signingProvenance(PROV2, ['#/', prov1.fullUrl], COUNTER_SIGNED, VERIFIER);
counterSigned.entry.push(prov2);
const ex2 = sign(counterSigned, prov2, VERIFIER);
// adding the counter-signature leaves the author's signature as it was
if (payloadOf(counterSigned, counterSigned.entry.find(e => e.fullUrl === prov1.fullUrl).resource) !== ex1.payload) {
  throw new Error('adding the counter-signature changed what the author signed');
}

// ---- output ----

/** JSON as the spec's examples write it ("name" : value), with the base64 left whole */
function pretty(v) {
  return JSON.stringify(v, null, 2).replace(/^(\s*"[^"]*"): /gm, '$1 : ');
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const fragments = {
  'signed-bundle': pretty(signed),
  'signed-jws': ex1.jws,
  'signed-header': pretty(ex1.header),
  'signed-payload': ex1.payload,
  'signed-payload-b64': ex1.payloadB64,
  'counter-entry': pretty(prov2),
  'counter-header': pretty(ex2.header),
  'counter-payload': ex2.payload,
  'cert': CERT_PEM.trim(),
  'key': KEY_PEM.trim()
};

let page = fs.readFileSync(PAGE, 'utf8');
for (const [name, text] of Object.entries(fragments)) {
  const start = `<!-- generated:${name} -->`;
  const end = `<!-- /generated:${name} -->`;
  const a = page.indexOf(start);
  const b = page.indexOf(end);
  if (a < 0 || b < a) {
    throw new Error(`the page has no ${start} ... ${end}`);
  }
  page = page.substring(0, a + start.length) + escapeHtml(text) + page.substring(b);
}
fs.writeFileSync(PAGE, page);

const out = process.argv[2];
if (out) {
  fs.writeFileSync(path.join(out, 'r6-example-signed.json'), JSON.stringify(signed, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'r6-example-counter-signed.json'), JSON.stringify(counterSigned, null, 2) + '\n');
}
console.log(`signed; the page is updated${out ? `, and the Bundles are in ${out}` : ''}`);
