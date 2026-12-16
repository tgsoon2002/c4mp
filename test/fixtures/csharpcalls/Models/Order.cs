namespace Shop.Models;

public class Order
{
    public int Id { get; set; }
    public Order(int id) { Id = id; }
    public Order() : this(0) { }
    public decimal Total() => 1m;
    public static Order Make(int id) => new Order(id);
    public void Refund() { Total(); this.Total(); }
}

public interface IRepo { void Save(Order o); }

public partial class Big { public void A() { } }
