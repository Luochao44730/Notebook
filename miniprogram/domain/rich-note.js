// Delta 与纯文本并存；笔记、草稿和搜索不依赖 HTML。
const imageLimit = 20 * 1024 * 1024
const maxImages = 9

function imageIds(delta) {
  return [...new Set((delta?.ops || []).map(op => op.insert?.image).filter(Boolean))]
}

function fromEditor(delta, paths) {
  if (!Array.isArray(delta?.ops)) throw new Error('暂时无法读取正文，请重试')
  const ops = []
  let rich = false
  let images = 0
  let chars = 0
  for (const op of delta.ops) {
    if (typeof op.insert === 'string') {
      if (!op.insert) continue
      chars += op.insert.length
      if (chars > 20001) throw new Error('正文最多 20,000 字')
      const { bold, italic, list } = op.attributes || {}
      // 按固定属性顺序保存，保留工具栏样式并让重试快照可比较。
      const attributes = {
        ...(bold === true ? { bold } : {}),
        ...(italic === true ? { italic } : {}),
        ...(['bullet', 'ordered'].includes(list) ? { list } : {})
      }
      const formatted = Object.keys(attributes).length > 0
      rich = rich || formatted
      const previous = ops[ops.length - 1]
      if (previous && typeof previous.insert === 'string' &&
        JSON.stringify(previous.attributes) === JSON.stringify(formatted ? attributes : undefined)) {
        previous.insert += op.insert
      } else {
        ops.push(formatted ? { insert: op.insert, attributes } : { insert: op.insert })
      }
    } else {
      // 原生编辑器可能把图片转换成 base64，data-local 仍保留传入的本机路径。
      const id = paths.get(op.attributes?.['data-local']) || paths.get(op.insert?.image)
      if (!id) throw new Error('请通过「插入图片」添加图片')
      if (++images > maxImages) throw new Error('一篇笔记最多插入 9 张图片')
      ops.push({ insert: { image: id } })
      rich = true
    }
  }
  if (ops.length > 4096) throw new Error('格式太复杂，请减少格式后重试')
  const body = ops.map(op => typeof op.insert === 'string' ? op.insert : '\n').join('').trim()
  // 清空后原生列表可能仍带样式的换行，不能当作有效正文。
  return { body, richDelta: rich && (body || images) ? { ops } : null }
}

// 每台设备使用自己的授权下载结果，旧版纯文本直接转换为 Quill 段落。
function toEditor(body, delta, paths) {
  if (!delta) return { ops: [{ insert: `${body}\n` }] }
  return {
    ops: delta.ops.map(op => {
      const id = op.insert?.image
      if (!id) return op
      const path = paths.get(id)
      if (!path) throw new Error('有图片暂未加载，请重试')
      return { insert: { image: path }, attributes: { 'data-local': path } }
    })
  }
}

module.exports = { fromEditor, toEditor, imageIds, imageLimit, maxImages }
