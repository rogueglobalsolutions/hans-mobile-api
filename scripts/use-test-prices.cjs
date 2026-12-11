// Local copy DB only: point product/variant Stripe price IDs at the TEST-mode catalog so web store
// checkout works with the local sk_test key. Stripe is read-only (prices.retrieve). Old IDs are
// saved to db-dumps/test-prices-backup.json (git-ignored). Run by db-pull.sh after a restore.
// Usage: node scripts/use-test-prices.cjs [--apply]   (LOCAL_DB overrides the expected database name)
const path = require('node:path')
const fs = require('node:fs')
const API = path.join(__dirname, '..')
process.chdir(API)
require(path.join(API, 'node_modules/dotenv')).config({ path: [path.join(API, '.env.local'), path.join(API, '.env')], quiet: true })
const { Client } = require(path.join(API, 'node_modules/pg'))
const Stripe = require(path.join(API, 'node_modules/stripe'))

const apply = process.argv.includes('--apply')
const key = process.env.STRIPE_SECRET_KEY || ''
if (!key.startsWith('sk_test_')) throw new Error('Refusing: STRIPE_SECRET_KEY is not a test key')
const stripe = new Stripe(key)

const rows = (file) => {
  const data = JSON.parse(fs.readFileSync(path.join(API, 'prisma/data', file), 'utf8'))
  return Object.entries(data).filter(([k]) => !k.startsWith('_')).flatMap(([, v]) => v)
}
const keyOf = (r) => `${String(r.product_name).trim()}|${String(r.variant ?? '').trim()}`
const live = new Map(rows('all_products.json').map((r) => [r.stripePriceId, keyOf(r)]))
const test = new Map(rows('all_products_test.json').map((r) => [keyOf(r), r]))

;(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  const name = (await db.query('select current_database() as d')).rows[0].d
  const expected = process.env.LOCAL_DB || 'hans_server_copy'
  if (name !== expected) throw new Error('Refusing: not the local copy DB (' + name + ')')

  const variants = (await db.query('select v.id, v."productId", v."stripePriceId", v."priceCents", p.name from "ProductVariant" v join "Product" p on p.id = v."productId"')).rows
  const products = (await db.query('select id, name, "stripeProductId", "stripeDefaultPriceId" from "Product"')).rows
  const map = new Map() // live price id -> test row
  const missing = []
  for (const id of new Set([...variants.map((v) => v.stripePriceId), ...products.map((p) => p.stripeDefaultPriceId)].filter(Boolean))) {
    if (id.startsWith('price_') && live.has(id) && test.has(live.get(id))) map.set(id, test.get(live.get(id)))
    else missing.push(id)
  }
  console.log(`variants ${variants.length}, products ${products.length}, live ids mapped ${map.size}, not mapped ${missing.length}`)

  let bad = 0
  for (const [liveId, row] of map) {
    const price = await stripe.prices.retrieve(row.stripePriceId)
    const ok = !price.livemode && price.active && price.currency === 'usd' && price.unit_amount === Math.round(row.product_price * 100)
    if (!ok) { bad++; console.log('BAD', liveId, row.stripePriceId, price.unit_amount, price.active) }
  }
  console.log(`verified ${map.size - bad}/${map.size} test prices in Stripe test mode`)
  if (bad || !apply) { await db.end(); return console.log(apply ? 'not applied' : 'dry run, nothing changed') }

  const backup = { variants: variants.map(({ id, stripePriceId }) => ({ id, stripePriceId })), products: products.map(({ id, stripeProductId, stripeDefaultPriceId }) => ({ id, stripeProductId, stripeDefaultPriceId })) }
  fs.mkdirSync(path.join(API, 'db-dumps'), { recursive: true })
  fs.writeFileSync(path.join(API, 'db-dumps', 'test-prices-backup.json'), JSON.stringify(backup, null, 1))
  await db.query('begin')
  let vu = 0, pu = 0
  for (const v of variants) {
    const t = map.get(v.stripePriceId)
    if (t) vu += (await db.query('update "ProductVariant" set "stripePriceId"=$1 where id=$2', [t.stripePriceId, v.id])).rowCount
  }
  for (const p of products) {
    const t = map.get(p.stripeDefaultPriceId)
    if (t) pu += (await db.query('update "Product" set "stripeDefaultPriceId"=$1, "stripeProductId"=$2 where id=$3', [t.stripePriceId, t.stripeProductId, p.id])).rowCount
  }
  await db.query('commit')
  console.log(`updated ${vu} variants, ${pu} products; backup saved`)
  await db.end()
})().catch((e) => { console.error(e.message); process.exit(1) })
