// Loại bỏ đệ quy key bắt đầu bằng "$" hoặc chứa "." khỏi req.body/params, ngăn NoSQL injection.
// req.query luôn là chuỗi phẳng (query parser ở index.js) nên không cần lọc.
function stripMongoOperators(value) {
  if (Array.isArray(value)) {
    value.forEach(stripMongoOperators);
    return value;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.')) {
        delete value[key];
      } else {
        stripMongoOperators(value[key]);
      }
    }
  }
  return value;
}

function sanitizeMongo(req, res, next) {
  if (req.body) stripMongoOperators(req.body);
  if (req.params) stripMongoOperators(req.params);
  next();
};

module.exports = sanitizeMongo;
module.exports.stripMongoOperators = stripMongoOperators;
