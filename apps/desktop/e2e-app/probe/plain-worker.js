import { listen } from './work.js'
listen(() => Object.getOwnPropertyNames(self).length + ' names')
