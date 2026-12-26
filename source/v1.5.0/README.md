# AuroraRun v1.5.0 源码（骨架版）

这是 v1.5.0 对外公开的源码骨架，**不含协议内核实现**。

## 有什么

| 文件 | 说明 |
| --- | --- |
| `core.py` | 会话管理、异步桥、日志环、任务生命周期、轨迹底座与学校定位 |
| `server.py` | HTTP 层，业务路由（卡密与授权模块已摘除） |
| `main.py` | pywebview 窗口与 Flask 启动 |
| `kernel_stub.py` | 内核占位，所有调用抛 `NotImplementedError` |
| `ui/` | 前端五个文件，界面、样式、3D 星场 |

## 没有什么

- 轨迹生成（原 `track_gen.py`）
- 上报协议与接口封装（原 `upstream.py` / `services.py`）
- 设备指纹生成（原 `devinfo.py`）
- 卡密与授权（`license.py` / `cardkey.py`）

内核调用在 `core.py` 里有 8 处，形态保留、实现删空：

```text
sdk.devices()                    生成设备身份，需含 uuid / device_name
sdk.login(user, password, ...)   登录，返回带 run_areas 的客户端
sdk.Client.from_session_file()   从落盘会话恢复客户端
sdk.services.api_get_task()      轮询上报任务，返回 status / result
sdk.schools()                    拉学校列表
sdk.close()                      关闭内核
moli_services.resolve_school_url()   学校代码 -> 接口根地址
moli_upstream.get_student_info()     拉学生信息，补姓名与跑区
```

## 轨迹底座怎么读

`tracks_dir()` 读的是 `MOLI_DIR/data/tracks/<学校代码>/`，`track_gen` 默认就认这个老路径；
`tracks_store_dir()` 读的是 `data/tracks/<学校代码>/`，打包后内核目录在临时区，写这里才不会丢。
骨架版把 `MOLI_DIR` 固定成 `APP_DIR/moli_core`，接回真内核时会被候选查找覆盖。

## 怎么跑起来

```powershell
pip install flask pywebview
python main.py
```

界面能开、轨迹页能画、导入弹窗能翻、记录页能读，点登录会撞 `NotImplementedError` —— 把 `kernel_stub.py` 换成你的内核即可继续。

## 说明

本项目与学校、平台及任何机构均无隶属关系。
