// The panel asks its own server through the bridge, then reports what the frame can and cannot reach.
const list = document.getElementById('list')
const probe = document.getElementById('probe')
window.climanager.call('todos.list').then((todos) => {
    for (const todo of todos) {
        const item = document.createElement('li')
        item.textContent = todo.label
        item.dataset.todo = todo.id
        list.appendChild(item)
    }
    document.body.dataset.loaded = String(todos.length)
}, (error) => {
    document.body.dataset.error = error.message
})
const reach = []
try { reach.push(`api:${typeof parent.api}`) } catch (error) { reach.push('api:blocked') }
try { reach.push(`origin:${window.origin}`) } catch (error) { reach.push('origin:?') }
probe.textContent = reach.join(' ')
