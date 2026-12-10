// Express 4 is installed under the alias `express4` for compatibility tests.
// It is type-compatible with the Express 5 types for everything we use.
declare module 'express4' {
  import express from 'express'
  export default express
}
