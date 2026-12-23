const { createLiveServer } = require('./server');

createLiveServer({ startPort: 3000 }).then(({ port, lan }) => {
  console.log(`[Live Studio] 服务已启动: http://localhost:${port}/`);
  for (const ip of lan) {
    console.log(`[Live Studio] 局域网地址: http://${ip}:${port}/`);
  }
});
